const REPORT_INTERVAL_MS = 300;

/** Names come in lower case ("oak log"); a message starts with a capital. */
export function sentence(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export interface HudInfo {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly chunks: number;
  readonly seed: number;
  /** Extra trailing detail, e.g. the render tier and scale. */
  readonly note?: string;
}

/** The debug line (fps, position, chunk count, seed) and the little toast
 * that names things — the block just selected, a mode just toggled. */
export class Hud {
  private readonly stats: HTMLDivElement;
  private readonly toast: HTMLDivElement;
  private readonly hint: HTMLDivElement;
  private hintText = "";
  private frames = 0;
  private lastReport = 0;
  private toastTimer: ReturnType<typeof setTimeout> | undefined;
  /** Frames per second over the last report window. */
  fps = 0;

  constructor(parent: HTMLElement) {
    this.stats = document.createElement("div");
    this.stats.id = "fps";
    this.toast = document.createElement("div");
    this.toast.id = "toast";
    this.hint = document.createElement("div");
    this.hint.id = "hint";
    parent.append(this.stats, this.toast, this.hint);
  }

  setStatsVisible(visible: boolean): void {
    this.stats.style.display = visible ? "block" : "none";
  }

  /** Shows a short message above the hotbar for a moment. */
  announce(message: string): void {
    this.toast.textContent = sentence(message);
    this.toast.classList.add("visible");
    if (this.toastTimer) clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => {
      this.toast.classList.remove("visible");
    }, 1400);
  }

  /** What the crosshair could do right now; null clears it. */
  setHint(text: string | null): void {
    if (text !== null && text !== this.hintText) {
      this.hintText = text;
      this.hint.textContent = sentence(text);
    }
    this.hint.classList.toggle("visible", text !== null);
  }

  frame(nowMs: number, info: HudInfo): void {
    this.frames++;
    if (nowMs - this.lastReport < REPORT_INTERVAL_MS) return;
    this.fps = Math.round((this.frames * 1000) / (nowMs - this.lastReport));
    this.frames = 0;
    this.lastReport = nowMs;
    const pos = `${Math.floor(info.x).toString()}, ${Math.floor(info.y).toString()}, ${Math.floor(info.z).toString()}`;
    const note = info.note ? ` · ${info.note}` : "";
    this.stats.textContent = `${this.fps.toString()} fps · (${pos}) · ${info.chunks.toString()} chunks · seed ${info.seed.toString()}${note}`;
  }
}
