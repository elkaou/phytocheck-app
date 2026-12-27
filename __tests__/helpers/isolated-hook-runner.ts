import type { DependencyList, ReactElement, SetStateAction } from "react";

/**
 * Harness de callbacks uniquement : aucun renderer, arbre enfant, commit React,
 * batching, StrictMode ni comportement concurrent n'est simulé.
 * Les providers produisent seulement leur vrai élément Context.Provider ; les
 * tests lisent ses props.value et exécutent explicitement les effets capturés.
 */
type Cleanup = void | (() => void);
type Slot =
  | { kind: "state"; value: unknown; setter: (value: unknown) => void }
  | { kind: "ref"; ref: { current: unknown } }
  | { kind: "callback"; value: unknown; deps: DependencyList | undefined }
  | {
      kind: "effect";
      deps: DependencyList | undefined;
      cleanup: Cleanup;
    };

let current: IsolatedHookRunner<unknown, unknown> | undefined;

function sameDeps(a: DependencyList | undefined, b: DependencyList | undefined) {
  return a !== undefined && b !== undefined && a.length === b.length &&
    a.every((value, index) => Object.is(value, b[index]));
}

function activeRunner() {
  if (!current) throw new Error("Hook invoqué hors du harness isolé");
  return current;
}

export class IsolatedHookRunner<Props, Value> {
  private slots: Slot[] = [];
  private cursor = 0;
  private pendingEffects = new Map<number, () => Cleanup>();
  private disposed = false;
  private props: Props;
  value!: Value;
  readonly stateWrites: Array<{ slot: number; value: unknown }> = [];

  constructor(
    private readonly provider: (props: Props) => ReactElement,
    props: Props,
  ) {
    this.props = props;
  }

  /** Appel direct du provider réel, pas un rendu React. */
  render(props: Props = this.props): Value {
    if (this.disposed) throw new Error("Harness déjà nettoyé");
    if (current) throw new Error("Harness imbriqués non supportés");
    this.props = props;
    this.cursor = 0;
    current = this as unknown as IsolatedHookRunner<unknown, unknown>;
    try {
      const element = this.provider(props);
      this.value = (element.props as { value: Value }).value;
      return this.value;
    } finally {
      current = undefined;
    }
  }

  state<T>(initial: T | (() => T)): [T, (value: SetStateAction<T>) => void] {
    const index = this.cursor++;
    let slot = this.slots[index];
    if (!slot) {
      const state: Extract<Slot, { kind: "state" }> = {
        kind: "state",
        value: typeof initial === "function" ? (initial as () => T)() : initial,
        setter: (update) => {
          state.value = typeof update === "function"
            ? (update as (previous: unknown) => unknown)(state.value)
            : update;
          this.stateWrites.push({ slot: index, value: state.value });
        },
      };
      this.slots[index] = slot = state;
    }
    if (slot.kind !== "state") throw new Error("Ordre useState incohérent");
    return [slot.value as T, slot.setter as (value: SetStateAction<T>) => void];
  }

  ref<T>(initial: T): { current: T } {
    const index = this.cursor++;
    let slot = this.slots[index];
    if (!slot) this.slots[index] = slot = { kind: "ref", ref: { current: initial } };
    if (slot.kind !== "ref") throw new Error("Ordre useRef incohérent");
    return slot.ref as { current: T };
  }

  callback<T>(callback: T, deps: DependencyList | undefined): T {
    const index = this.cursor++;
    const slot = this.slots[index];
    if (slot && slot.kind !== "callback") throw new Error("Ordre useCallback incohérent");
    if (!slot || !sameDeps(slot.deps, deps)) {
      this.slots[index] = { kind: "callback", value: callback, deps };
      return callback;
    }
    return slot.value as T;
  }

  effect(effect: () => Cleanup, deps: DependencyList | undefined) {
    const index = this.cursor++;
    const slot = this.slots[index];
    if (slot && slot.kind !== "effect") throw new Error("Ordre useEffect incohérent");
    if (!slot || !sameDeps(slot.deps, deps)) {
      this.slots[index] = { kind: "effect", deps, cleanup: slot?.cleanup };
      this.pendingEffects.set(index, effect);
    }
  }

  /** Les effets ne sont jamais exécutés automatiquement par un setter. */
  runEffects() {
    const effects = [...this.pendingEffects];
    this.pendingEffects.clear();
    for (const [index, effect] of effects) {
      const slot = this.slots[index];
      if (slot.kind !== "effect") throw new Error("Effet capturé invalide");
      slot.cleanup?.();
      slot.cleanup = effect();
    }
  }

  cleanup() {
    this.disposed = true;
    this.pendingEffects.clear();
    for (const slot of this.slots) {
      if (slot.kind === "effect") {
        slot.cleanup?.();
        slot.cleanup = undefined;
      }
    }
  }
}

/** Seuls ces hooks remplacent React ; createElement/createContext restent réels. */
export const isolatedHooks = {
  useState: <T>(initial: T | (() => T)) => activeRunner().state(initial),
  useRef: <T>(initial: T) => activeRunner().ref(initial),
  useEffect: (effect: () => Cleanup, deps?: DependencyList) =>
    activeRunner().effect(effect, deps),
  useCallback: <T>(callback: T, deps?: DependencyList) =>
    activeRunner().callback(callback, deps),
};
