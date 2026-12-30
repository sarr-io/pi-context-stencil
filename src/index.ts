import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { getCurrentSystemMessage } from "@earendil-works/pi-ai";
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
const name = "context-stencil", kinds = Object.keys(legend) as Kind[], ink = parseColor("#18222d");
const roles = { system: "s", user: "u", assistant: "a", toolResult: "r", bashExecution: "b", custom: "x", branchSummary: "n", compactionSummary: "c" } as const;
const parts = { thinking: "h", toolCall: "t", image: "i" } as const;
const project = (p: SessionProjection) => p.entries.flatMap(({ sourceEntry, messages }) => messages.map((m) => ({ id: sourceEntry.id, m })));
const keyOf = (m: Message) => JSON.stringify([m.role, m.timestamp, m.role === "toolResult" ? m.toolCallId : m.role === "assistant" ? m.responseId : null]);
const clean = (s: string) => stripVTControlCharacters(s).replace(/[^\P{Cc}\n\t]/gu, "").trim();

function preview(id: string, m: Message) {
	const k = roles[m.role];
	const row = (kind: Kind, text: string, title: string = legend[kind][0]) => ({ id, kind, title: clean(title).replace(/\s+/g, " "), text: clean(text) });
	if (m.role === "system") return [row(k, [typeof m.content === "string" ? m.content : m.content.map((b) => b.text).join("\n"), ...Object.values(m.sections ?? {})].filter(Boolean).join("\n\n"))];
	if (m.role === "bashExecution") return [row(k, m.output, m.command)];
	if (m.role === "branchSummary" || m.role === "compactionSummary") return [row(k, m.summary)];
	const title = m.role === "toolResult" ? m.toolName : m.role === "custom" ? m.customType : m.role === "assistant" ? m.model : undefined;
	if (typeof m.content === "string") return [row(k, m.content, title)];
	if (!m.content.length) return [row(k, m.role === "assistant" ? m.errorMessage ?? m.stopReason : "", title)];
	return m.content.map((b) => b.type === "text" ? row(k, b.text, title) : b.type === "toolCall" ? row("t", JSON.stringify(b.arguments, null, 2), b.name)
		: b.type === "thinking" ? row("h", b.redacted ? "[redacted]" : b.thinking) : row("i", b.mimeType));
}

export default function (pi: ExtensionAPI) {
	const resetPath = join(getAgentDir(), `${name}-auto-reset`);
	const latest = (branch: SessionEntry[]) =>
		branch.findLast((e): e is CustomEntry<Masks> => e.type === "custom" && e.customType === name)?.data ?? {};
	let active: Masks = {};
	pi.on("before_agent_start", (_, { sessionManager }) => {
		active = latest(sessionManager.getBranch());
		if (existsSync(resetPath) && Object.keys(active).length) pi.appendEntry(name, active = {});
	});
	pi.on("agent_settled", () => { active = {}; });
	pi.on("context_with_system", ({ messages }, { sessionManager }) => {
		if (!Object.keys(active).length) return;
		const entries = project(sessionManager.buildSessionProjection()), index = Map.groupBy(entries, ({ m }) => keyOf(m));
		const dropped = new Set<string>(), systems = entries.filter(({ m }) => m.role === "system");
		const folded = systems.length > 1 && systems.some(({ id }) => active[id]?.includes("s")) && !messages.slice(1).some((m) => m.role === "system")
			? getCurrentSystemMessage(systems.map(({ id, m }) => active[id]?.includes("s") ? { ...m, content: "", sections: undefined } : m)) : undefined;
		return { messages: messages.flatMap((m, i): Message[] => {
			const queue = index.get(keyOf(m)), match = queue && queue.length > 1 ? queue.findIndex((e) => JSON.stringify(e.m) === JSON.stringify(m)) : 0;
			const id = match >= 0 ? queue?.splice(match, 1)[0]?.id : undefined, mask = id ? active[id] : undefined, k = roles[m.role];
			if (m.role === "system") return [i === 0 && folded ? { ...m, content: folded.content, sections: folded.sections } : mask?.includes(k) ? { ...m, content: "", sections: undefined } : m];
			if (m.role === "toolResult" && dropped.delete(m.toolCallId)) return [];
			if (!("content" in m) || !Array.isArray(m.content) || !m.content.length) return mask?.includes(k) ? [] : [m];
			const content = m.content.filter((b) => {
				const hidden = mask?.includes(b.type === "text" ? k : parts[b.type]);
				if (b.type === "toolCall") hidden ? dropped.add(b.id) : dropped.delete(b.id);
				return !hidden;
			});
			return content.length === m.content.length ? [m] : content.length ? [{ ...m, content } as Message] : [];
		}) };
	});

	pi.registerCommand("context", { description: "Inspect and mask conversation context", async handler(_, ctx) {
		if (ctx.mode !== "tui") return;
		const blocks = project(ctx.sessionManager.buildSessionProjection()).flatMap(({ id, m }) => preview(id, m));
		let masks = latest(ctx.sessionManager.getBranch());
		await ctx.ui.custom<void>((tui, theme, _, done) => {
			const input = new Input({ prompt: "/ ", placeholder: "Find literal text" }), colors = new Map(kinds.map((k) => [k, parseColor(legend[k][1])]));
			const badge = (k: Kind, text: string) => theme.style(text, { bg: colors.get(k), fg: ink });
			let kind: Kind | undefined, recover = false, search = false, top = 0, page = 1;
			const matching = (filter?: Kind) => blocks.filter(({ id, kind: k, title, text }) => (!filter || k === filter)
				&& Boolean(masks[id]?.includes(k)) === recover && `${title}\n${text}`.toLowerCase().includes(input.getValue().toLowerCase()));
			const menu: Component & Focusable = { focused: false, invalidate() {}, render(w) {
				const shown = matching(kind), detail = recover || kind || search || input.getValue(), h = tui.terminal.rows;
				input.focused = menu.focused && search;
				const head = [theme.fg("accent", `Context Stencil · ${recover ? "Recovery" : "Context"} · ${kind ? legend[kind][0] : "All kinds"} · ${shown.length}/${blocks.length}`), ...(search || input.getValue() ? input.render(w) : [])];
				const keys = kinds.map((k) => badge(k, ` ${k}/${k.toUpperCase()} ${legend[k][0]} `)).join(" ");
				const help = `Lowercase filter · Shift ${recover ? "recover" : "mask"} · / find · Tab ${recover ? "context" : "recovery"} · Esc back\n! Auto-reset before next run: ${existsSync(resetPath) ? "on" : "off"}`;
				const foot = wrapTextWithAnsi(`${keys}\n${help}`, w).slice(-Math.max(1, h - head.length - 1));
				const width = Math.min(30, w), columns = Math.max(1, Math.floor((w + 1) / (width + 1)));
				const rows = detail ? shown.flatMap(({ kind: k, title, text }) => [`${badge(k, ` ${k.toUpperCase()} `)} ${title}`, ...wrapTextWithAnsi(text.slice(0, 4096), w).slice(0, 8), ""])
					: shown.reduce<string[]>((rows, { kind: k, title, text }, i) => {
						const cell = badge(k, truncateToWidth(` ${k.toUpperCase()} ${text.replace(/\s+/g, " ") || title}`, width, "", true));
						if (i % columns) rows[rows.length - 1] += ` ${cell}`; else rows.push(cell);
						return rows;
					}, []);
				page = Math.max(1, h - head.length - foot.length - 1);
				top = Math.max(0, Math.min(top, rows.length - page));
				const body = rows.slice(top, top + page);
				return [...head, ...(body.length ? body : ["No matching blocks."]), ...Array(page - Math.max(1, body.length) + 1).fill(""), ...foot].slice(0, h).map((s) => truncateToWidth(s, w, "", true));
			}, handleMouse(e) { if (e.type === "wheel" && e.wheelDelta) { top += e.wheelDelta; tui.requestRender(); return { handled: true }; } }, handleInput(data) {
				const key = parseKey(data), k = kinds.find((k) => k === key?.replace(/^shift\+/, "").toLowerCase());
				if (key === "ctrl+c") return done();
				if (["up", "down", "pageUp", "pageDown"].includes(key ?? "")) top += key === "up" ? -1 : key === "down" ? 1 : key === "pageUp" ? -page : page;
				else if (search) { if (key === "enter" || key === "escape") search = false; else input.handleInput(data); top = 0; }
				else if (key === "escape") { if (kind || input.getValue()) { kind = undefined; input.setValue(""); } else if (recover) recover = false; else return done(); top = 0; }
				else if (key === "tab") { recover = !recover; top = 0; }
				else if (key === "/") search = true;
				else if (key === "!" || key === "shift+1") {
					try { if (existsSync(resetPath)) rmSync(resetPath, { force: true }); else writeFileSync(resetPath, "", { mode: 0o600 }); }
					catch (err) { ctx.ui.notify(String(err), "error"); }
				} else if (k && key === k) { kind = kind === k ? undefined : k; top = 0; }
				else if (k && (!kind || kind === k)) {
					const ids = new Set(matching(k).map((b) => b.id)), next = { ...masks };
					for (const id of ids) {
						const remaining = recover ? next[id].filter((kind) => kind !== k) : [...(next[id] ?? []), k];
						if (remaining.length) next[id] = remaining; else delete next[id];
					}
					if (ids.size) pi.appendEntry(name, masks = next);
				}
				tui.requestRender();
			} };
			return menu;
		}, { overlay: true, overlayOptions: { anchor: "top-left", width: "100%" } });
	} });
}
