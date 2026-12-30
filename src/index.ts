import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { getCurrentSystemMessage, getSystemMessageText } from "@earendil-works/pi-ai";
import { getAgentDir, type CustomEntry, type ExtensionAPI, type SessionEntry, type SessionProjection } from "@earendil-works/pi-coding-agent";
import { type Component, type Focusable, Input, parseColor, parseKey, truncateToWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";

type Message = SessionProjection["messages"][number];
const legend = {
	s: ["System", "#92b9e9"], u: ["User", "#79d3c6"], a: ["Assistant", "#a6d68b"], h: ["Thinking", "#b6a7da"],
	t: ["Tool call", "#f4bd72"], r: ["Tool result", "#eea18d"], b: ["Bash", "#e5d17c"], x: ["Custom", "#a0cdf3"],
	n: ["Branch summary", "#e4add8"], c: ["Compaction summary", "#efa2b1"], i: ["Image", "#c7cecb"],
} as const;
type Kind = keyof typeof legend;
type Masks = Record<string, Kind[]>;
type Config = { kinds: Kind[]; applyEveryRun: boolean };
const name = "context-stencil", kinds = Object.keys(legend) as Kind[], ink = parseColor("#18222d");
const roles = { system: "s", user: "u", assistant: "a", toolResult: "r", bashExecution: "b", custom: "x", branchSummary: "n", compactionSummary: "c" } as const;
const parts = { thinking: "h", toolCall: "t", image: "i" } as const;
const project = (p: SessionProjection) => p.entries.flatMap(({ sourceEntry, messages }) => messages.map((message) => ({ id: sourceEntry.id, message })));
const latest = (branch: SessionEntry[]) => branch.findLast((entry): entry is CustomEntry<Masks> => entry.type === "custom" && entry.customType === name)?.data ?? {};
const effective = (branch: SessionEntry[], masks: Masks, { kinds, applyEveryRun }: Config): Masks =>
	applyEveryRun && kinds.length ? Object.fromEntries(branch.map(({ id }) => [id, [...(masks[id] ?? []), ...kinds]])) : masks;
const messageKey = (message: Message) => JSON.stringify([message.role, message.timestamp, message.role === "toolResult" ? message.toolCallId : message.role === "assistant" ? message.responseId : null]);
const clean = (s: string) => stripVTControlCharacters(s).replace(/[^\P{Cc}\n\t]/gu, "").trim();

function preview(id: string, message: Message) {
	const kind = roles[message.role];
	const block = (kind: Kind, text: string, title: string = legend[kind][0], size = text.length) =>
		({ id, kind, title: clean(title).replace(/\s+/g, " "), text: clean(text), size });
	if (message.role === "system") return [block(kind, getSystemMessageText(message))];
	if (message.role === "bashExecution") return [block(kind, message.output, message.command, message.command.length + message.output.length)];
	if (message.role === "branchSummary" || message.role === "compactionSummary") return [block(kind, message.summary)];
	const title = message.role === "assistant" ? message.model : message.role === "toolResult" ? message.toolName : message.role === "custom" ? message.customType : undefined;
	if (typeof message.content === "string") return [block(kind, message.content, title)];
	if (!message.content.length) return [block(kind, message.role === "assistant" ? message.errorMessage ?? message.stopReason : "", title)];
	return message.content.map((part) => {
		switch (part.type) {
			case "text": return block(kind, part.text, title);
			case "toolCall": return block("t", JSON.stringify(part.arguments, null, 2), part.name, JSON.stringify(part.arguments).length);
			case "thinking": return block("h", part.redacted ? "[redacted]" : part.thinking);
			case "image": return block("i", part.mimeType, undefined, Buffer.byteLength(part.data, "base64"));
		}
	});
}

export default function (pi: ExtensionAPI) {
	const path = join(getAgentDir(), `${name}.json`);
	const readConfig = (): Config => {
		try { return JSON.parse(readFileSync(path, "utf8")); }
		catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
			return { kinds: [], applyEveryRun: false };
		}
	};
	let active: Masks = {};
	pi.on("before_agent_start", (_, { sessionManager }) => {
		const branch = sessionManager.getBranch();
		active = effective(branch, latest(branch), readConfig());
	});
	pi.on("agent_settled", () => { active = {}; });
	pi.on("context_with_system", ({ messages }, { sessionManager }) => {
		if (!Object.keys(active).length) return;
		const entries = project(sessionManager.buildSessionProjection());
		const index = Map.groupBy(entries, ({ message }) => messageKey(message));
		const dropped = new Set<string>();
		const systems = entries.filter(({ message }) => message.role === "system");
		let folded: ReturnType<typeof getCurrentSystemMessage>;
		if (systems.length > 1 && systems.some(({ id }) => active[id]?.includes("s")) && !messages.slice(1).some((message) => message.role === "system")) {
			const head = messages[0], original = getCurrentSystemMessage(systems.map(({ message }) => message));
			if (head?.role === "system" && original && getSystemMessageText(head) === getSystemMessageText(original)) {
				folded = getCurrentSystemMessage(systems.map(({ id, message }) => active[id]?.includes("s") ? { ...message, content: "", sections: undefined } : message));
			}
		}
		return { messages: messages.flatMap((message, i): Message[] => {
			const queue = index.get(messageKey(message));
			const match = queue && queue.length > 1 ? queue.findIndex((entry) => JSON.stringify(entry.message) === JSON.stringify(message)) : 0;
			const entry = match >= 0 ? queue?.splice(match, 1)[0] : undefined;
			const mask = entry && active[entry.id], kind = roles[message.role];
			if (message.role === "system") {
				if (i === 0 && folded) return [{ ...message, content: folded.content, sections: folded.sections }];
				if (mask?.includes("s") && entry?.message.role === "system" && getSystemMessageText(message) === getSystemMessageText(entry.message)) {
					return [{ ...message, content: "", sections: undefined }];
				}
				return [message];
			}
			if (message.role === "toolResult" && dropped.delete(message.toolCallId)) return [];
			if (!("content" in message) || !Array.isArray(message.content) || !message.content.length) return mask?.includes(kind) ? [] : [message];
			const content = message.content.filter((part) => {
				const hidden = mask?.includes(part.type === "text" ? kind : parts[part.type]);
				if (part.type === "toolCall") {
					if (hidden) dropped.add(part.id);
					else dropped.delete(part.id);
				}
				return !hidden;
			});
			if (content.length === message.content.length) return [message];
			return content.length ? [{ ...message, content } as Message] : [];
		}) };
	});

	pi.registerCommand("context", { description: "Inspect and mask conversation context", async handler(_, ctx) {
		if (ctx.mode !== "tui") return;
		const blocks = project(ctx.sessionManager.buildSessionProjection()).flatMap(({ id, message }) => preview(id, message));
		const branch = ctx.sessionManager.getBranch();
		let masks = latest(branch), config = readConfig();
		await ctx.ui.custom<void>((tui, theme, _, done) => {
			const input = new Input({ prompt: "/ ", placeholder: "Find literal text" });
			const colors = new Map(kinds.map((kind) => [kind, parseColor(legend[kind][1])]));
			const badge = (kind: Kind, text: string) => theme.style(text, { bg: colors.get(kind), fg: ink });
			let kind: Kind | undefined, mode: "search" | "global" | undefined, recover = false, top = 0, page = 1;
			const matching = (filter = kind) => {
				const selected = effective(branch, masks, config), query = input.getValue().toLowerCase();
				return blocks.filter((block) => (!filter || block.kind === filter) && Boolean(selected[block.id]?.includes(block.kind)) === recover
					&& (!query || block.title.toLowerCase().includes(query) || block.text.toLowerCase().includes(query)));
			};
			const menu: Component & Focusable = { focused: false, invalidate() {}, render(width) {
				const shown = matching(), height = tui.terminal.rows;
				const find = mode === "search" || input.getValue(), detail = recover || kind || find;
				input.focused = menu.focused && mode === "search";
				const title = `Context Stencil · ${recover ? "Recovery" : "Context"} · ${kind ? legend[kind][0] : "All kinds"} · ${shown.length}/${blocks.length}`;
				const head = [theme.fg("accent", title), ...(find ? input.render(width) : [])];
				const keys = kinds.map((kind) => badge(kind, ` ${kind}/${kind.toUpperCase()} ${legend[kind][0]}${config.kinds.includes(kind) ? "*" : ""} `)).join(" ");
				const help = `Lowercase filter · Shift ${recover ? "recover" : "mask"} · / find · Tab ${recover ? "context" : "recovery"} · Esc back`;
				const globals = mode === "global" ? "Press a legend letter to toggle its global mask · Esc cancel" : `! + letter Global mask (*) · = Apply global masks each run: ${config.applyEveryRun ? "on" : "off"}`;
				const foot = wrapTextWithAnsi(`${keys}\n${help}\n${globals}`, width).slice(-Math.max(1, height - head.length - 1));
				const rows: string[] = [];
				let used = 0;
				const min = Math.min(8, width), max = Math.max(min, Math.floor(width / 2));
				for (const block of shown) {
					if (detail) {
						const sources = recover ? [masks[block.id]?.includes(block.kind) && "branch", config.applyEveryRun && config.kinds.includes(block.kind) && "global"].filter(Boolean) : [];
						rows.push(`${badge(block.kind, ` ${block.kind.toUpperCase()} `)} ${block.title}${sources.length ? ` [${sources.join(" + ")}]` : ""}`, ...wrapTextWithAnsi(block.text.slice(0, 4096), width).slice(0, 8), "");
						continue;
					}
					const ratio = Math.min(1, Math.log2(1 + block.size / 32) / 9);
					const cells = Math.round(min + (max - min) * ratio);
					const label = ` ${block.kind.toUpperCase()} ${block.text.slice(0, 512).replace(/\s+/g, " ") || block.title}`;
					const tile = badge(block.kind, truncateToWidth(label, cells, "", true));
					if (used && used + cells + 1 <= width) {
						rows[rows.length - 1] += ` ${tile}`;
						used += cells + 1;
					} else { rows.push(tile); used = cells; }
				}
				if (!rows.length) rows.push("No matching blocks.");
				page = Math.max(1, height - head.length - foot.length - 1);
				top = Math.max(0, Math.min(top, rows.length - page));
				const body = rows.slice(top, top + page), gap = Array(Math.max(0, height - head.length - body.length - foot.length)).fill("");
				return [...head, ...body, ...gap, ...foot].slice(0, height).map((line) => truncateToWidth(line, width, "", true));
			}, handleMouse(event) {
				if (event.type !== "wheel" || !event.wheelDelta) return;
				top += event.wheelDelta;
				tui.requestRender();
				return { handled: true };
			}, handleInput(data) {
				const key = parseKey(data), letter = kinds.find((kind) => kind === key?.replace(/^shift\+/, "").toLowerCase());
				if (key === "ctrl+c") return done();
				if (mode === "search") {
					if (key === "enter" || key === "escape") mode = undefined;
					else input.handleInput(data);
					top = 0;
				} else if (key === "=" || (mode === "global" && letter)) {
					try {
						const next = readConfig(), pending = `${path}.${process.pid}`;
						if (key === "=") next.applyEveryRun = !next.applyEveryRun;
						else if (letter) next.kinds = next.kinds.includes(letter) ? next.kinds.filter((kind) => kind !== letter) : [...next.kinds, letter];
						writeFileSync(pending, `${JSON.stringify(next)}\n`, { mode: 0o600 });
						renameSync(pending, path);
						config = next;
					} catch (error) { ctx.ui.notify(String(error), "error"); }
					mode = undefined;
				} else if (key === "!" || key === "shift+1") mode = mode === "global" ? undefined : "global";
				else if (mode === "global") { if (key === "escape") mode = undefined; }
				else if (key === "escape") {
					if (kind || input.getValue()) { kind = undefined; input.setValue(""); }
					else if (recover) recover = false;
					else return done();
					top = 0;
				} else if (key === "tab") { recover = !recover; top = 0; }
				else if (key === "/") { mode = "search"; top = 0; }
				else if (key === "up" || key === "down") top += key === "up" ? -1 : 1;
				else if (key === "pageUp" || key === "pageDown") top += key === "pageUp" ? -page : page;
				else if (letter === key && letter) { kind = kind === letter ? undefined : letter; top = 0; }
				else if (letter && (!kind || kind === letter)) {
					const matches = matching(letter).filter(({ id }) => !recover || masks[id]?.includes(letter));
					if (!matches.length) return;
					const next = { ...masks };
					for (const id of new Set(matches.map((block) => block.id))) {
						const remaining = recover ? next[id].filter((kind) => kind !== letter) : [...(next[id] ?? []), letter];
						if (remaining.length) next[id] = remaining;
						else delete next[id];
					}
					pi.appendEntry(name, next);
					masks = next;
				}
				tui.requestRender();
			} };
			return menu;
		}, { overlay: true, overlayOptions: { anchor: "top-left", width: "100%" } });
	} });
}
