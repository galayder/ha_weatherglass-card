import { LitElement, css, html, nothing, type CSSResultGroup, type PropertyValues, type TemplateResult } from "lit";
import { property, query, state } from "lit/decorators.js";
import "../rive-runtime"; // must run before any Rive instance is created
import {
  Alignment,
  Fit,
  Layout,
  Rive,
  StateMachineInputType,
  type FileAsset,
  type FontAsset,
  type StateMachineInput,
  type ViewModelInstance,
} from "@rive-app/webgl2";
import { loadFont, ROBOTO_URL } from "../fonts/font-loader";
import type { BaseRiveCardConfig, HomeAssistant, RiveFitName } from "../types";

/**
 * Shared behaviour for every Rive card:
 * - stores `hass` and the validated config
 * - creates the Rive instance once the canvas exists, and recreates it when
 *   the file, artboard, state machine or fit changes
 * - keeps the drawing surface sized to the canvas with a ResizeObserver
 * - frees the Rive instance (and its WebGL context) when the card is removed
 *
 * Subclasses implement `validateConfig`, `watchedEntities` and `syncToRive`.
 */
export abstract class BaseRiveCard<
  TConfig extends BaseRiveCardConfig = BaseRiveCardConfig,
> extends LitElement {
  @property({ attribute: false }) hass?: HomeAssistant;

  @state() protected config?: TConfig;
  @state() protected loadError?: string;

  @query("canvas") protected canvas?: HTMLCanvasElement;

  protected rive?: Rive;
  private riveReady = false;
  private resizeObserver?: ResizeObserver;
  private visibilityObserver?: IntersectionObserver;
  /** Last answer from the visibility observer; assume visible until it reports. */
  private canvasVisible = true;

  // ---- Home Assistant card API ---------------------------------------------

  setConfig(config: TConfig): void {
    if (!config || typeof config !== "object") {
      throw new Error("Invalid configuration");
    }
    if (config.src !== undefined && typeof config.src !== "string") {
      throw new Error("'src' must be the URL of a .riv file");
    }
    if (!config.src && !this.defaultSrc()) {
      throw new Error("You must set 'src' to the URL of a .riv file");
    }
    this.validateConfig(config);
    this.config = { ...config };
  }

  getCardSize(): number {
    return 3;
  }

  getGridOptions(): Record<string, number> {
    return { columns: 6, rows: 3, min_rows: 2 };
  }

  // ---- Hooks for subclasses -----------------------------------------------

  /** Throw an Error with a readable message if the card-specific config is invalid. */
  protected abstract validateConfig(config: TConfig): void;

  /** Entity ids whose state changes should be pushed into Rive. */
  protected abstract watchedEntities(): string[];

  /** Push the current Home Assistant state into the Rive state machine. */
  protected abstract syncToRive(hass: HomeAssistant, rive: Rive): void;

  /** Optional content drawn on top of the canvas (labels, buttons). */
  protected renderOverlay(): TemplateResult | typeof nothing {
    return nothing;
  }

  /** Called when the canvas is clicked. */
  protected handleTap(): void {}

  /** The .riv used when config has no `src`. Cards that ship their own file override this. */
  protected defaultSrc(): string | undefined {
    return undefined;
  }

  /**
   * Artboard shown when config has no `artboard`. Without one Rive picks the
   * file's first artboard; cards whose file holds others (e.g. dev-only ones)
   * name theirs.
   */
  protected defaultArtboard(): string | undefined {
    return undefined;
  }

  /**
   * State machine played when config has no `state_machine`. Data binding only
   * runs inside a playing state machine, so cards that ship their own .riv set this.
   */
  protected defaultStateMachine(): string | undefined {
    return undefined;
  }

  /** Canvas height used when config has no `height`. */
  protected defaultHeight(): string {
    return "200px";
  }

  /** Re-run syncToRive now (e.g. when data arrives from outside hass, like a forecast). */
  protected requestSync(): void {
    this.pushHass();
  }

  /**
   * Whether the .riv draws through script GPU canvases (WGSL shaders). Rive
   * renders those only when the file is loaded with `enableGPUCanvas`.
   */
  protected usesGpuCanvas(): boolean {
    return false;
  }

  /**
   * Drawing-buffer pixels per CSS pixel. Twice the screen's density (max 4):
   * the browser scales the canvas down, which smooths edges everywhere —
   * Rive turns off the canvas's own MSAA on some GPUs (Chrome on Macs).
   */
  protected renderPixelRatio(): number {
    return Math.min(4, (window.devicePixelRatio || 1) * 2);
  }

  /** Fit used when config has no `fit`. */
  protected defaultFit(): RiveFitName {
    return "contain";
  }

  /** Font assets the card supplies to Rive at load time: asset name → TTF/OTF URL. */
  protected fontAssets(): Record<string, string> {
    return { Roboto: ROBOTO_URL };
  }

  // ---- Data binding helpers (view models) ----------------------------------
  // Paths use "/" for nested view models, e.g. "day3/high". Missing
  // properties are ignored, so a .riv without a property doesn't break a card.

  /** The view model instance bound to the artboard (`autoBind`), once loaded. */
  protected get viewModel(): ViewModelInstance | undefined {
    return (this.riveReady && this.rive?.viewModelInstance) || undefined;
  }

  protected setVmString(path: string, value: string): void {
    const prop = this.viewModel?.string(path);
    if (prop && prop.value !== value) prop.value = value;
  }

  /**
   * The corner radius (CSS px) the dashboard gives this card: ha-card's own,
   * which comes from the theme (--ha-card-border-radius) like every other
   * card's. 12 (Home Assistant's default) before the card is laid out.
   */
  protected cardRadius(): number {
    const card = this.renderRoot.querySelector("ha-card");
    const radius = card ? parseFloat(getComputedStyle(card).borderTopLeftRadius) : NaN;
    return Number.isFinite(radius) ? radius : 12;
  }

  protected setVmNumber(path: string, value: number): void {
    const prop = this.viewModel?.number(path);
    if (prop && prop.value !== value) prop.value = value;
  }

  protected setVmBoolean(path: string, value: boolean): void {
    const prop = this.viewModel?.boolean(path);
    if (prop && prop.value !== value) prop.value = value;
  }

  /** `argb`: 0xAARRGGBB. */
  protected setVmColor(path: string, argb: number): void {
    const prop = this.viewModel?.color(path);
    if (prop && prop.value !== argb) prop.value = argb;
  }

  protected setVmEnum(path: string, value: string): void {
    const prop = this.viewModel?.enum(path);
    if (prop && prop.value !== value) prop.value = value;
  }

  protected fireVmTrigger(path: string): void {
    this.viewModel?.trigger(path)?.trigger();
  }

  // ---- State machine input helpers (legacy) --------------------------------

  /** @deprecated State machine inputs are deprecated in Rive; use the setVm* data binding helpers. */
  protected findInput(name: string): StateMachineInput | undefined {
    const machine = this.config?.state_machine ?? this.defaultStateMachine();
    if (!this.rive || !machine) return undefined;
    return this.rive.stateMachineInputs(machine)?.find((i) => i.name === name);
  }

  /** @deprecated Use setVmBoolean (data binding). */
  protected setBooleanInput(name: string, value: boolean): void {
    const input = this.findInput(name);
    if (input?.type === StateMachineInputType.Boolean && input.value !== value) {
      input.value = value;
    }
  }

  /** @deprecated Use setVmNumber (data binding). */
  protected setNumberInput(name: string, value: number): void {
    const input = this.findInput(name);
    if (input?.type === StateMachineInputType.Number && input.value !== value) {
      input.value = value;
    }
  }

  /** @deprecated Use fireVmTrigger (data binding). */
  protected fireTrigger(name: string): void {
    const input = this.findInput(name);
    if (input?.type === StateMachineInputType.Trigger) input.fire();
  }

  // ---- Lifecycle -----------------------------------------------------------

  override connectedCallback(): void {
    super.connectedCallback();
    // HA detaches and reattaches cards when switching views; rebuild if needed.
    if (this.hasUpdated && !this.rive) this.createRive();
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.destroyRive();
  }

  protected override shouldUpdate(changed: PropertyValues): boolean {
    if (changed.size === 1 && changed.has("hass")) {
      // Canvas content is drawn by Rive, so only push state, don't re-render.
      this.pushHassIfChanged(changed.get("hass") as HomeAssistant | undefined);
      return false;
    }
    return true;
  }

  protected override updated(changed: PropertyValues): void {
    if (changed.has("config")) {
      const prev = changed.get("config") as TConfig | undefined;
      if (!prev || this.riveConfigChanged(prev, this.config!)) {
        this.createRive();
      } else {
        this.pushHass();
      }
    } else if (changed.has("hass")) {
      this.pushHassIfChanged(changed.get("hass") as HomeAssistant | undefined);
    }
  }

  protected override render(): TemplateResult {
    if (!this.config) return html``;
    const height = this.config.height ?? this.defaultHeight();
    return html`
      <ha-card>
        <div class="stage" style="height: ${height}">
          <canvas @click=${() => this.handleTap()}></canvas>
          ${this.renderOverlay()}
        </div>
        ${this.loadError
          ? html`<div class="error">${this.loadError}</div>`
          : nothing}
      </ha-card>
    `;
  }

  // ---- Rive management -----------------------------------------------------

  private riveConfigChanged(a: TConfig, b: TConfig): boolean {
    return (
      a.src !== b.src ||
      a.artboard !== b.artboard ||
      a.state_machine !== b.state_machine ||
      a.fit !== b.fit
    );
  }

  private createRive(): void {
    this.destroyRive();
    const canvas = this.canvas;
    const config = this.config;
    if (!canvas || !config || !this.isConnected) return;

    this.loadError = undefined;
    const src = config.src || this.defaultSrc()!;
    const fonts = this.fontAssets();
    const rive = new Rive({
      canvas,
      src,
      artboard: config.artboard ?? this.defaultArtboard(),
      stateMachine: config.state_machine ?? this.defaultStateMachine(),
      autoplay: true,
      autoBind: true,
      enableGPUCanvas: this.usesGpuCanvas(),
      layout: new Layout({
        fit: (config.fit ?? this.defaultFit()) as Fit,
        alignment: Alignment.Center,
      }),
      assetLoader: (asset: FileAsset) => {
        const url = asset.isFont ? fonts[asset.name] : undefined;
        if (!url) return false;
        void loadFont(url).then((font) => {
          if (font && this.rive === rive) (asset as FontAsset).setFont(font);
        });
        return true;
      },
      onLoad: () => {
        if (this.rive !== rive) return;
        this.riveReady = true;
        rive.resizeDrawingSurfaceToCanvas(this.renderPixelRatio());
        this.pushHass();
        // Autoplay starts rendering right after onLoad returns, undoing any stop
        // the visibility observer issued while loading; re-apply it afterwards.
        queueMicrotask(() => {
          if (this.rive === rive && !this.canvasVisible) rive.stopRendering();
        });
      },
      onLoadError: () => {
        if (this.rive !== rive) return;
        this.loadError = `Could not load ${src}`;
      },
    });
    this.rive = rive;

    this.resizeObserver = new ResizeObserver(() => {
      if (this.riveReady) this.rive?.resizeDrawingSurfaceToCanvas(this.renderPixelRatio());
    });
    this.resizeObserver.observe(canvas);

    // Don't spend frames on a card that's scrolled out of view.
    this.visibilityObserver = new IntersectionObserver((entries) => {
      const visible = entries.some((e) => e.isIntersecting);
      this.canvasVisible = visible;
      if (visible) this.rive?.startRendering();
      else this.rive?.stopRendering();
    });
    this.visibilityObserver.observe(canvas);
  }

  private destroyRive(): void {
    this.resizeObserver?.disconnect();
    this.resizeObserver = undefined;
    this.visibilityObserver?.disconnect();
    this.visibilityObserver = undefined;
    this.riveReady = false;
    if (this.rive) {
      this.rive.cleanup();
      this.rive = undefined;
    }
  }

  private pushHass(): void {
    if (this.hass && this.rive && this.riveReady) {
      this.syncToRive(this.hass, this.rive);
    }
  }

  private pushHassIfChanged(prev: HomeAssistant | undefined): void {
    if (!this.hass) return;
    const changed =
      !prev ||
      this.watchedEntities().some((id) => prev.states[id] !== this.hass!.states[id]);
    if (changed) this.pushHass();
  }

  static override styles: CSSResultGroup = css`
    :host {
      display: block;
    }
    ha-card {
      overflow: hidden;
      height: 100%;
    }
    .stage {
      position: relative;
      width: 100%;
    }
    canvas {
      display: block;
      width: 100%;
      height: 100%;
      cursor: pointer;
    }
    .error {
      padding: 8px 16px;
      color: var(--error-color, #db4437);
    }
  `;
}
