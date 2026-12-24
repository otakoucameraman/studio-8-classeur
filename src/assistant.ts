// Onglet « Assistant » : Claude range, copie, vérifie et fait le point avec ses outils.
import { api, isTauri, listen, type AgentItem, type AgentTask } from "./api";
import { habitsNote } from "./learn";
import { h, settings, toast } from "./ui";

interface AgentEvent { kind: "text" | "tool" | "result" | "done" | "error"; text: string; ok?: boolean }
interface ConfirmReq { id: number; title: string; detail: string; items: string[] }

const EXAMPLES = [
  "Cherche toutes les vidéos dans le dossier ouvert et ses sous-dossiers, et copie-les dans un nouveau dossier « Vidéos regroupées ».",
  "Vérifie la livraison du projet ouvert : photos choisies mais pas livrées, livrées en trop, doublons.",
  "Fais le point : pour chaque shooting, ce qui est livré et ce qui reste à faire.",
  "Trouve les doublons et les photos ratées (floues, yeux fermés) dans le dossier ouvert, et propose des étoiles.",
];

export class Assistant {
  root: HTMLElement;
  log = h("div.as-log");
  input = h("textarea.as-input", { rows: 3, placeholder: "Demandez à Claude… (Entrée pour envoyer, Maj+Entrée pour aller à la ligne)" }) as HTMLTextAreaElement;
  sendBtn = h("button.primary", "Envoyer") as HTMLButtonElement;
  micBtn = h("button.as-mic", { title: "Parler au lieu d'écrire (dictée de l'ordinateur)" }, "🎤 Parler") as HTMLButtonElement;
  isMac = /Mac/i.test(navigator.platform || navigator.userAgent);
  stopBtn = h("button.danger", { style: "display:none" }, "Arrêter") as HTMLButtonElement;
  ctxBox = h("label.as-ctx");
  withCtx = true;
  running = false;
  /** Après « Arrêter » : on n'affiche plus ce que la tâche abandonnée envoie encore. */
  stopped = false;
  working: HTMLElement | null = null;

  constructor(root: HTMLElement, private context: () => { text: string; label: string }) {
    this.root = root;
    root.classList.add("assistant");
    const ctxCheck = h("input", { type: "checkbox", checked: true, onchange: (e: Event) => { this.withCtx = (e.target as HTMLInputElement).checked; } });
    this.ctxBox.append(ctxCheck, h("span.ctx-label"));
    root.append(
      h("div.as-head",
        h("div", h("h2", "✦ Assistant Claude"), h("div.small.muted", "Il trie, vérifie, range et fait le point. Il copie sans rien écraser et vous demande avant de déplacer, noter ou supprimer.")),
        h("div.grow"),
        h("button", { title: "Effacer la conversation et repartir de zéro", onclick: () => this.reset() }, "Nouvelle conversation")),
      this.log,
      h("div.as-foot", this.ctxBox, h("div.row", this.input, h("div.as-btns", this.micBtn, this.sendBtn, this.stopBtn))),
    );
    this.sendBtn.onclick = () => this.send();
    this.stopBtn.onclick = () => this.stop();
    this.micBtn.onclick = () => this.dictate();
    this.input.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); this.send(); }
    });
    this.welcome();
    this.restore();
    listen<AgentEvent>("agent-event", (e) => this.onEvent(e));
    listen<ConfirmReq>("agent-confirm", (r) => this.onConfirm(r));
  }

  show() {
    const c = this.context();
    (this.ctxBox.querySelector(".ctx-label") as HTMLElement).textContent = c.label ? "Joindre : " + c.label : "Aucun dossier ouvert dans Trier";
    this.ctxBox.style.visibility = c.label ? "" : "hidden";
    this.input.focus();
  }

  /** Lance la dictée du système dans la zone de texte : on parle, le texte s'écrit tout seul. */
  async dictate() {
    this.input.focus();
    const end = this.input.value.length;
    this.input.setSelectionRange(end, end);
    let ok = false;
    try { ok = await api.startDictation(); } catch { ok = false; }
    if (ok) {
      toast(this.isMac ? "Parlez… Le texte s'écrit tout seul. Cliquez sur « OK » ou appuyez sur Fn pour arrêter, puis Envoyer." : "Parlez… Le texte s'écrit tout seul. Cliquez sur le micro pour arrêter, puis Envoyer.", "info", 6000);
      this.input.focus();
    } else {
      toast(this.isMac
        ? "Activez la dictée une fois : Réglages Système → Clavier → Dictée → Activer. Ensuite : bouton Parler, ou appuyez deux fois sur Fn."
        : "Appuyez sur Windows + H pour dicter. La première fois, Windows peut demander d'activer la reconnaissance vocale.", "err", 10000);
    }
  }

  welcome() {
    this.log.replaceChildren(h("div.as-welcome",
      h("p", "Exemples de demandes :"),
      ...EXAMPLES.map((t) => h("button.as-ex", { onclick: () => { this.input.value = t; this.input.focus(); } }, t)),
      h("p.small", "🎤 Vous pouvez aussi parler : bouton ", h("b", "Parler"), this.isMac ? ", ou appuyez deux fois sur la touche Fn." : ", ou touches Windows + H."),
      !settings.claudeKey && isTauri ? h("p.warn-text", "Ajoutez d'abord votre clé API Anthropic dans Réglages → Claude.") : null));
  }

  /** Réaffiche la conversation d'avant la fermeture de l'application et les tâches interrompues. */
  async restore() {
    let mem;
    try { mem = await api.agentMemory(); } catch { return; }
    if (!mem || (!mem.items.length && !mem.interrupted.length) || this.running) return;
    this.log.querySelector(".as-welcome")?.remove();
    for (const it of mem.items) this.add(this.itemEl(it));
    for (const t of mem.interrupted) this.add(this.interruptedEl(t));
  }

  itemEl(it: AgentItem): HTMLElement {
    switch (it.kind) {
      case "me": return h("div.as-msg.me", it.text);
      case "text": return h("div.as-msg.claude", it.text);
      case "error": return h("div.as-msg.err", it.text);
      case "sep": return h("div.as-sep", it.text.replace(/^—\s*|\s*—$/g, ""));
      case "note": return h("div.as-note.small.muted", it.text);
      default: {
        const el = h("div.as-step" + (it.ok === true ? ".ok" : it.ok === false ? ".fail" : ""), h("span.dot"), it.text);
        if (it.detail) el.append(h("span.small.muted", " — " + it.detail));
        return el;
      }
    }
  }

  interruptedEl(t: AgentTask): HTMLElement {
    const safe = ["copy_files", "move_files"].includes(t.tool)
      ? h("div.small.muted", "Sans risque : rien n'est jamais écrasé, et un fichier coupé en cours de copie n'est jamais pris pour un fichier complet.")
      : null;
    const btns = h("div.row");
    const card = h("div.as-confirm", h("div.strong", "Tâche interrompue : " + t.summary), safe, btns);
    const close = (label: string) => btns.replaceChildren(h("span.small.muted", label));
    btns.append(
      h("button.primary", { onclick: () => {
        if (this.running) return toast("Claude travaille déjà : attendez la fin.", "err");
        if (!settings.claudeKey && isTauri) return toast("Ajoutez votre clé API Anthropic dans Réglages → Claude", "err", 6000);
        api.agentTaskStatus(t.id, "resumed").catch(() => {});
        close("↻ Reprise demandée");
        const copy = t.tool === "copy_files" ? " Ne recopie que ce qui manque à la destination, pour ne pas créer de doublons « (2) »." : "";
        this.input.value = `La tâche « ${t.summary} » a été interrompue par la fermeture de l'application. Vérifie ce qui a déjà été fait (sans rien écraser) et termine-la.${copy}`;
        this.send();
      } }, "Reprendre"),
      h("button", { onclick: () => { api.agentTaskStatus(t.id, "ignored").catch(() => {}); close("Ignorée"); } }, "Ignorer"));
    return card;
  }

  stop() {
    api.agentStop().catch(() => {});
    if (!this.running) return;
    this.stopped = true;
    this.setRunning(false);
    this.add(h("div.as-msg.err", "Arrêté. Rien d'autre ne sera fait."));
    this.log.querySelectorAll(".as-confirm .row").forEach((r) => { if (r.querySelector("button")) r.replaceChildren(h("span.small.muted", "Annulé")); });
  }

  reset() {
    if (this.running) this.stop();
    api.agentReset();
    this.welcome();
  }

  async send() {
    const text = this.input.value.trim();
    if (!text || this.running) return;
    if (!settings.claudeKey && isTauri) return toast("Ajoutez votre clé API Anthropic dans Réglages → Claude", "err", 6000);
    this.log.querySelector(".as-welcome")?.remove();
    this.input.value = "";
    this.add(h("div.as-msg.me", text));
    const c = this.context();
    this.stopped = false;
    this.setRunning(true);
    try {
      await api.agentSend(settings.claudeKey, text, [this.withCtx ? c.text : "", habitsNote()].filter(Boolean).join("\n\n"));
    } catch (e) {
      // L'erreur est déjà affichée par l'évènement « error » ; sinon on la montre ici.
      if (this.running && !this.stopped) this.onEvent({ kind: "error", text: String(e) });
    }
  }

  setRunning(on: boolean) {
    this.running = on;
    this.sendBtn.disabled = on;
    this.stopBtn.style.display = on ? "" : "none";
    this.working?.remove();
    this.working = on ? h("div.as-working", h("span.spinner"), "Claude travaille…") : null;
    if (this.working) this.add(this.working);
  }

  add(el: HTMLElement) {
    if (this.working && el !== this.working) this.log.insertBefore(el, this.working); else this.log.append(el);
    this.log.scrollTop = this.log.scrollHeight;
  }

  onEvent(e: AgentEvent) {
    if (this.stopped) { if (e.kind === "done" || e.kind === "error") window.dispatchEvent(new Event("planche:agent-done")); return; }
    switch (e.kind) {
      case "text": this.add(h("div.as-msg.claude", e.text)); break;
      case "tool": this.add(h("div.as-step", h("span.dot"), e.text)); break;
      case "result": {
        const steps = this.log.querySelectorAll(".as-step");
        const last = steps[steps.length - 1] as HTMLElement | undefined;
        if (last) { last.classList.add(e.ok ? "ok" : "fail"); if (e.text) last.append(h("span.small.muted", " — " + e.text)); }
        break;
      }
      case "error": this.add(h("div.as-msg.err", e.text)); this.setRunning(false); break;
      case "done": this.setRunning(false); window.dispatchEvent(new Event("planche:agent-done")); break;
    }
  }

  onConfirm(r: ConfirmReq) {
    if (this.stopped) { api.agentConfirm(r.id, false); return; }
    const card = h("div.as-confirm",
      h("div.strong", r.title),
      r.detail ? h("div.small", r.detail) : null,
      r.items.length ? h("div.namelist", ...r.items.map((n) => h("span", n))) : null);
    const done = (ok: boolean) => {
      api.agentConfirm(r.id, ok);
      btns.replaceChildren(h("span.small" + (ok ? ".ok-text" : ".muted"), ok ? "✓ Autorisé" : "✗ Refusé"));
    };
    const btns = h("div.row", h("button.primary", { onclick: () => done(true) }, "Autoriser"), h("button", { onclick: () => done(false) }, "Refuser"));
    card.append(btns);
    this.add(card);
    window.dispatchEvent(new CustomEvent("planche:agent-ask"));
  }
}
