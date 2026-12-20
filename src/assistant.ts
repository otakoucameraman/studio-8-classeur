// Onglet « Assistant » : Claude range, copie, vérifie et fait le point avec ses outils.
import { api, isTauri, listen } from "./api";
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
  stopBtn = h("button.danger", { style: "display:none" }, "Arrêter") as HTMLButtonElement;
  ctxBox = h("label.as-ctx");
  withCtx = true;
  running = false;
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
      h("div.as-foot", this.ctxBox, h("div.row", this.input, h("div.as-btns", this.sendBtn, this.stopBtn))),
    );
    this.sendBtn.onclick = () => this.send();
    this.stopBtn.onclick = () => { api.agentStop(); };
    this.input.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); this.send(); }
    });
    this.welcome();
    listen<AgentEvent>("agent-event", (e) => this.onEvent(e));
    listen<ConfirmReq>("agent-confirm", (r) => this.onConfirm(r));
  }

  show() {
    const c = this.context();
    (this.ctxBox.querySelector(".ctx-label") as HTMLElement).textContent = c.label ? "Joindre : " + c.label : "Aucun dossier ouvert dans Trier";
    this.ctxBox.style.visibility = c.label ? "" : "hidden";
    this.input.focus();
  }

  welcome() {
    this.log.replaceChildren(h("div.as-welcome",
      h("p", "Exemples de demandes :"),
      ...EXAMPLES.map((t) => h("button.as-ex", { onclick: () => { this.input.value = t; this.input.focus(); } }, t)),
      !settings.claudeKey && isTauri ? h("p.warn-text", "Ajoutez d'abord votre clé API Anthropic dans Réglages → Claude.") : null));
  }

  reset() {
    if (this.running) api.agentStop();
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
    this.setRunning(true);
    try {
      await api.agentSend(settings.claudeKey, text, this.withCtx ? c.text : "");
    } catch (e) {
      // L'erreur est déjà affichée par l'évènement « error » ; sinon on la montre ici.
      if (this.running) this.onEvent({ kind: "error", text: String(e) });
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
