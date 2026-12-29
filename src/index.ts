import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { getCurrentSystemMessage } from "@earendil-works/pi-ai";
import { getAgentDir, type CustomEntry, type ExtensionAPI, type ExtensionContext, type SessionProjection } from "@earendil-works/pi-coding-agent";
import { type Component, type Focusable, fuzzyMatch, Input, parseColor, parseKey, truncateToWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";

type Message = SessionProjection["messages"][number];
const kinds = {
	s: ["System", "#92b9e9"], u: ["User", "#79d3c6"], a: ["Assistant", "#a6d68b"], h: ["Thinking", "#b6a7da"],
	t: ["Tool call", "#f4bd72"], r: ["Tool result", "#eea18d"], b: ["Bash", "#e5d17c"], x: ["Custom", "#a0cdf3"],
	n: ["Branch summary", "#e4add8"], c: ["Compaction summary", "#efa2b1"], i: ["Image", "#c7cecb"],
} as const;
type Kind = keyof typeof kinds;
type Clear = { kind: Kind; ids: string[]; time: number };
const name = "context-window", keys = Object.keys(kinds) as Kind[], ink = parseColor("#18222d");
const roles = { system: "s", user: "u", assistant: "a", toolResult: "r", bashExecution: "b", custom: "x", branchSummary: "n", compactionSummary: "c" } as const;
const parts = { thinking: "h", toolCall: "t", image: "i" } as const;
const kindOf = (m: Message, type: "text" | keyof typeof parts = "text") => type === "text" ? roles[m.role] : parts[type];
const configName = (k: Kind) => kinds[k][0].toLowerCase().replaceAll(" ", "-");
const keyOf = (m: Message) => JSON.stringify([m.role, m.timestamp, m.role === "toolResult" ? m.toolCallId : m.role === "assistant" ? m.responseId : null]);
const project = (p: SessionProjection) => p.entries.flatMap(({ sourceEntry, messages }) => messages.map((m) => ({ id: sourceEntry.id, m })));
const cleared = (list: Clear[], k: Kind, id?: string) => id !== undefined && list.some((c) => c.kind === k && c.ids.includes(id));
const clean = (s: string) => stripVTControlCharacters(s).replace(/[^\P{Cc}\n\t]/gu, "").trim();

function preview(id: string, m: Message) {
	const row = (kind: Kind, text: string, title: string = kinds[kind][0], size = text.length) => ({ id, kind, title: clean(title).replace(/\s+/g, " "), text: clean(text), size });
	const k = kindOf(m);
	if (m.role === "system") return [row(k, [typeof m.content === "string" ? m.content : m.content.map((b) => b.text).join("\n"), ...Object.values(m.sections ?? {})].filter(Boolean).join("\n\n"))];
	if (m.role === "bashExecution") return [row(k, m.output, m.command, m.command.length + m.output.length)];
	if (m.role === "branchSummary" || m.role === "compactionSummary") return [row(k, m.summary)];
	const title = m.role === "toolResult" ? m.toolName : m.role === "custom" ? m.customType : m.role === "assistant" ? m.model : kinds[k][0];
	if (typeof m.content === "string") return [row(k, m.content, title)];
	if (!m.content.length) return [row(k, m.role === "assistant" ? m.errorMessage ?? m.stopReason : "", title)];
	return m.content.map((b) => row(kindOf(m, b.type), b.type === "text" ? b.text : b.type === "thinking" ? b.redacted ? "[redacted]" : b.thinking
		: b.type === "toolCall" ? JSON.stringify(b.arguments, null, 2) : b.mimeType, b.type === "toolCall" ? b.name : b.type === "text" ? title : undefined, b.type === "image" ? b.data.length : undefined));
}

export default function (pi: ExtensionAPI) {
	const path = join(getAgentDir(), `${name}.json`), colors = new Map(keys.map((k) => [k, parseColor(kinds[k][1])]));
	const globalMasks = () => {
		try { const data = JSON.parse(readFileSync(path, "utf8")) as string[]; return new Set(keys.filter((k) => k !== "u" && data.includes(configName(k)))); }
		catch (err) { if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err; return new Set<Kind>(); }
	};
	const latest = (s: ExtensionContext["sessionManager"]) => (s.getBranch().findLast((e): e is CustomEntry<Clear[]> => e.type === "custom" && e.customType === name)?.data ?? []);
	pi.on("context_with_system", ({ messages }, { sessionManager }) => {
		const global = globalMasks(), local = latest(sessionManager);
		if (!global.size && !local.length) return;
		const hidden = (k: Kind, id?: string) => global.has(k) || cleared(local, k, id);
		const entries = local.length ? project(sessionManager.buildSessionProjection()) : [];
		const index = Map.groupBy(entries, ({ m }) => keyOf(m)), dropped = new Set<string>();
		const systems = entries.flatMap(({ id, m }) => m.role === "system" ? [hidden("s", id) ? { ...m, content: "", sections: undefined } : m] : []);
		const folded = local.some((c) => c.kind === "s") && systems.length > 1 && !messages.slice(1).some((m) => m.role === "system") ? getCurrentSystemMessage(systems) : undefined;
		return { messages: messages.flatMap((m, i): Message[] => {
			const queue = index.get(keyOf(m));
			const exact = queue && queue.length > 1 ? queue.findIndex((e) => JSON.stringify(e.m) === JSON.stringify(m)) : 0;
			const id = queue?.splice(Math.max(0, exact), 1)[0]?.id, k = kindOf(m);
			if (m.role === "system") return [i === 0 && folded && !global.has("s") ? { ...m, content: folded.content, sections: folded.sections } : hidden(k, id) ? { ...m, content: "", sections: undefined } : m];
			if (m.role === "toolResult" && (global.has("t") || dropped.has(m.toolCallId))) return [];
			if (!("content" in m) || !Array.isArray(m.content) || !m.content.length) return hidden(k, id) ? [] : [m];
			const content = m.content.filter((b) => {
				const drop = hidden(kindOf(m, b.type), id);
				if (b.type === "toolCall") drop ? dropped.add(b.id) : dropped.delete(b.id);
				return !drop;
			});
			return content.length ? [content.length === m.content.length ? m : { ...m, content } as Message] : [];
		}) };
	});
	pi.on("cache_warming_decision", (_, ctx) => globalMasks().size || latest(ctx.sessionManager).length ? { action: "stop" } : undefined);

	pi.registerCommand("context", { description: "Inspect and mask conversation context", async handler(_, ctx) {
		if (ctx.mode !== "tui") return;
		const blocks = project(ctx.sessionManager.buildSessionProjection()).flatMap(({ id, m }) => preview(id, m));
		let local = latest(ctx.sessionManager), global = globalMasks();
		const save = (next: Clear[]) => { pi.appendEntry(name, next); local = next; };
		await ctx.ui.custom<void>((tui, theme, _, done) => {
			const input = new Input({ prompt: "/ ", placeholder: "Fuzzy search" });
			let kind: Kind | undefined, mode: "search" | "recover" | "global" | undefined, top = Infinity, page = 1, selected = 0;
			const badge = (k: Kind, s: string) => theme.style(s, { bg: colors.get(k), fg: ink });
			const move = (n: number) => { if (mode === "recover") selected = Math.max(0, Math.min(selected + n, local.length - 1)); else top += n; tui.requestRender(); };
			const menu: Component & Focusable = { focused: false, invalidate() {}, render(w) {
				const query = input.getValue().trim(), detail = kind || query || mode === "search", recover = mode === "recover";
				const shown = blocks.filter((b) => (!kind || kind === b.kind) && !global.has(b.kind) && !cleared(local, b.kind, b.id) && (!query || fuzzyMatch(query, `${b.title}\n${b.text}`).matches));
				input.focused = menu.focused && mode === "search";
				const title = recover ? `Recover · ${local.length}` : `${mode === "global" ? "Global masks" : kind ? kinds[kind][0] : detail ? "Search" : "Overview"} · ${shown.length}/${blocks.length}`;
				const head = [theme.fg("accent", `Context Stencil · ${title}`), ...(!recover && (input.focused || query) ? input.render(w) : [])];
				const legend = keys.filter((k) => mode !== "global" || k !== "u").map((k) => badge(k, ` ${k}${mode === "global" ? "" : `/${k.toUpperCase()}`} ${kinds[k][0]}${global.has(k) ? "*" : ""} `)).join(" ");
				const help = recover ? "↑↓ / wheel select · Enter restore · Esc back" : mode === "global" ? "Press a kind to toggle · * global on · Esc back" : mode === "search" ? "Enter keep query · Esc overview" : "Lowercase filter · uppercase clear · / search · Tab recover · ! global · Esc back/close";
				const h = tui.terminal.rows, foot = wrapTextWithAnsi(recover || mode === "search" ? help : `${legend}\n${help}`, w).slice(-Math.max(1, h - head.length - 1));
				const gap = h > head.length + foot.length + 1 ? [""] : [];
				page = Math.max(1, h - head.length - foot.length - gap.length);
				const rows = recover ? local.map((c, i) => `${i === selected ? "›" : " "} ${badge(c.kind, kinds[c.kind][0])} · ${c.ids.length} entries · ${new Date(c.time).toLocaleString()}`)
					: detail ? shown.flatMap((b) => [`${badge(b.kind, ` ${b.kind.toUpperCase()} `)} ${b.title}`, ...wrapTextWithAnsi(b.text.slice(0, 4096), w).slice(0, 8), ""]) : [];
				if (!recover && !detail) {
					let used = 0;
					for (const b of shown) {
						const width = Math.min(w, Math.round(8 + Math.max(0, w / 2 - 8) * Math.min(1, Math.log2(1 + b.size / 32) / 9)));
						if (!used || used + width + 1 > w) { rows.push(""); used = 0; }
						const text = `${b.kind.toUpperCase()} ${(b.text.slice(0, 512) || b.title).replace(/\s+/g, " ")}`;
						rows[rows.length - 1] += (used ? " " : "") + badge(b.kind, truncateToWidth(text, width, "", true));
						used += width + Number(used > 0);
					}
				}
				if (!rows.length) rows.push(recover ? "No masks to recover." : "No matching blocks.");
				if (recover) top = Math.min(selected, Math.max(top, selected - page + 1));
				top = Math.max(0, Math.min(top, rows.length - page));
				const body = rows.slice(top, top + page);
				return [...head, ...body, ...Array(page - body.length).fill(""), ...gap, ...foot].slice(0, h).map((s) => truncateToWidth(s, w, ""));
			}, handleMouse(e) { if (e.type === "wheel" && e.wheelDelta) { move(e.wheelDelta); return { handled: true }; } }, handleInput(data) {
				const key = parseKey(data), k = keys.find((k) => k === key?.replace(/^shift\+/, "").toLowerCase());
				if (key === "ctrl+c") return done();
				if (key === "up" || key === "down" || key === "pageUp" || key === "pageDown") return move(key === "up" ? -1 : key === "down" ? 1 : key === "pageUp" ? -page : page);
				if (key === "escape") {
					if (mode === "recover" || mode === "global") mode = undefined;
					else if (mode || kind || input.getValue()) { mode = kind = undefined; input.setValue(""); } else return done();
					top = kind || input.getValue() ? 0 : Infinity;
				} else if (key === "tab") { mode = mode === "recover" ? undefined : "recover"; selected = 0; top = mode || kind || input.getValue() ? 0 : Infinity; }
				else if (mode === "recover") { if (key === "enter" && local[selected]) { save(local.filter((_, i) => i !== selected)); return move(0); } }
				else if (mode === "search") { if (key === "enter") mode = undefined; else { input.handleInput(data); top = 0; } }
				else if (mode === "global") {
					if (!k || k === "u") return;
					try {
						const next = globalMasks(), pending = `${path}.${process.pid}`;
						if (!next.delete(k)) next.add(k);
						writeFileSync(pending, `${JSON.stringify([...next].map(configName))}\n`, { mode: 0o600 });
						renameSync(pending, path); global = next; mode = undefined;
					} catch (err) { ctx.ui.notify(String(err), "error"); }
				} else if (key === "/") { mode = "search"; top = 0; }
				else if (key === "!" || key === "shift+1") mode = "global";
				else if (k === key && k) { kind = k; top = 0; }
				else if (k) {
					const ids = [...new Set(blocks.filter((b) => b.kind === k && !cleared(local, k, b.id)).map((b) => b.id))];
					if (ids.length) save([{ kind: k, ids, time: Date.now() }, ...local]);
				}
				tui.requestRender();
			} };
			return menu;
		}, { overlay: true, overlayOptions: { anchor: "top-left", width: "100%" } });
	} });
}
