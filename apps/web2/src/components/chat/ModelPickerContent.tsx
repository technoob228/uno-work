import {
  type EnvironmentId,
  type ProviderInstanceId,
  type ProviderDriverKind,
  type ResolvedKeybindingsConfig,
} from "@t3tools/contracts";
import { LegendList, type LegendListRef } from "@legendapp/list/react";
import { resolveSelectableModel } from "@t3tools/shared/model";
import {
  memo,
  type ReactNode,
  type RefObject,
  useMemo,
  useState,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
} from "react";
import { SearchIcon } from "lucide-react";
import { ModelListRow } from "./ModelListRow";
import { unoGatewayModelId } from "./unoModelIds";
import { premiumCreditHeading } from "./PremiumCreditNotice";
import { useAiStatus } from "../../lib/aiStatusReactQuery";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import { usePrimaryEnvironmentId } from "../../environments/primary";
import { modelCannotRunCodingAgent, modelMatchesCapabilityFilter } from "./modelCapabilities";
import { ModelPickerSidebar, type ModelPickerSidebarPaneState } from "./ModelPickerSidebar";
import { isModelPickerNewModel } from "./modelPickerModelHighlights";
import {
  parseProviderSetupKey,
  providerPaneBadgeLabel,
  providerSetupKey,
  resolveProviderPaneKind,
} from "./modelPickerProviderPane";
import { ProviderSetupListRow } from "./ProviderSetupListRow";
import { ProviderSetupPane } from "./ProviderSetupPane";
import type { HarnessSetupApi } from "../harness/useHarnessSetup";
import {
  createModelPickerSearchIndex,
  getModelPickerSearchTokens,
  scoreModelPickerSearchIndex,
  type ModelPickerSearchIndex,
} from "./modelPickerSearch";
import {
  Combobox,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxList,
  ComboboxListVirtualized,
} from "../ui/combobox";
import { Button } from "../ui/button";
import {
  Menu,
  MenuCheckboxItem,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";
import {
  Select,
  SelectGroup,
  SelectGroupLabel,
  SelectItem,
  SelectPopup,
  SelectTrigger,
} from "../ui/select";
import { ModelEsque, PROVIDER_ICON_BY_PROVIDER } from "./providerIconUtils";
import {
  modelPickerJumpCommandForIndex,
  modelPickerJumpIndexFromCommand,
  resolveShortcutCommand,
  shortcutLabelForCommand,
} from "../../keybindings";
import { useSettings, useUpdateSettings } from "~/hooks/useSettings";
import { cn } from "~/lib/utils";
import { Spinner } from "../ui/spinner";
import { TooltipProvider } from "../ui/tooltip";
import { Explain } from "../Explain";
import type { ProviderInstanceEntry } from "../../providerInstances";
import { providerModelKey, sortProviderModelItems } from "../../modelOrdering";
import { showHarnessUpFront } from "../../secondaryHarnesses";
import {
  useModelPickerFilterStore,
  type UnoCapabilityFilter,
  type UnoSortMode,
  type UnoTierFilter,
} from "./modelPickerFilterState";

type ModelPickerItem = {
  slug: string;
  name: string;
  shortName?: string;
  subProvider?: string;
  capabilities?: ModelEsque["capabilities"];
  instanceId: ProviderInstanceId;
  driverKind: ProviderDriverKind;
  instanceDisplayName: string;
  instanceAccentColor?: string | undefined;
  continuationGroupKey?: string | undefined;
  searchIndex: ModelPickerSearchIndex;
};

const EMPTY_MODEL_JUMP_LABELS = new Map<string, string>();
/**
 * Uno AI hours: the Uno list is short and grouped (the gateway marks models
 * with `uno_group`); these are the group headings in order.
 */
const UNO_GROUP_ORDER = ["included", "premium", "personal", "custom"] as const;
type UnoPickerGroup = (typeof UNO_GROUP_ORDER)[number];
const UNO_GROUP_LABEL: Record<UnoPickerGroup, string> = {
  included: "Included in your AI time",
  premium: "Premium · from premium credit",
  personal: "Private GPU",
  custom: "Custom models",
};
/** Console → GPU → My models: import / upload / deploy the person's own model. */
export const UNO_UPLOAD_MODEL_URL = "https://console.uno.place/gpu/models";

function unoPickerGroup(model: Pick<ModelPickerItem, "capabilities">): UnoPickerGroup | null {
  const group = model.capabilities?.metadata?.unoGroup;
  return group === "included" || group === "premium" || group === "personal" || group === "custom"
    ? group
    : null;
}

/**
 * Harnesses whose list is the Uno gateway's catalog (with `uno_group`): Uno
 * Code and Hermes show the same short grouped list.
 */
function listsUnoGatewayCatalog(driverKind: ProviderDriverKind | undefined): boolean {
  return driverKind === "uno" || driverKind === "hermes";
}

/** The gateway has AI hours: at least one Uno model is Smart/Fast or premium. */
export function isCuratedUnoModelList(
  models: ReadonlyArray<Pick<ModelPickerItem, "driverKind" | "capabilities">>,
): boolean {
  return models.some((model) => {
    if (!listsUnoGatewayCatalog(model.driverKind)) return false;
    const group = unoPickerGroup(model);
    return group === "included" || group === "premium";
  });
}
/**
 * Claude / GPT / Gemini are paused upstream and come back as premium models.
 * Until the gateway lists any of them, a quiet caption closes the Premium group.
 */
export const UNO_PREMIUM_COMING_SOON_TEXT = "Claude, GPT and Gemini — coming soon";
const UNO_PREMIUM_COMING_SOON_VENDORS = ["anthropic/", "openai/", "google/"] as const;

/** Show the caption while there is a Premium group without Claude / GPT / Gemini in it. */
export function showUnoPremiumComingSoon(
  models: ReadonlyArray<Pick<ModelPickerItem, "slug" | "driverKind" | "capabilities">>,
): boolean {
  const premium = models.filter(
    (model) => listsUnoGatewayCatalog(model.driverKind) && unoPickerGroup(model) === "premium",
  );
  return (
    premium.length > 0 &&
    !premium.some((model) => {
      const gatewayId = unoGatewayModelId(model.slug);
      return UNO_PREMIUM_COMING_SOON_VENDORS.some((vendor) => gatewayId.startsWith(vendor));
    })
  );
}
const MODEL_PICKER_VIRTUALIZE_THRESHOLD = 80;
const UNO_TIER_RANK: Record<Exclude<UnoTierFilter, "all">, number> = {
  frontier: 0,
  strong: 1,
  cheap: 2,
};
const UNO_TIER_FILTER_OPTIONS = [
  { value: "all", label: "All tiers" },
  { value: "frontier", label: "Frontier" },
  { value: "strong", label: "Strong" },
  { value: "cheap", label: "Average" },
] as const satisfies ReadonlyArray<{ value: UnoTierFilter; label: string }>;
const UNO_SORT_OPTIONS = [
  { value: "recommended", label: "Recommended" },
  { value: "price-asc", label: "Price low-high" },
  { value: "price-desc", label: "Price high-low" },
  { value: "tier", label: "Tier best-first" },
] as const satisfies ReadonlyArray<{ value: UnoSortMode; label: string }>;
const UNO_CAPABILITY_FILTER_OPTIONS = [
  { value: "tools", label: "Tools" },
  { value: "image-input", label: "Image input" },
  { value: "image-output", label: "Image generation" },
  { value: "streaming", label: "Streaming" },
] as const satisfies ReadonlyArray<{ value: UnoCapabilityFilter; label: string }>;
const UNO_PROVIDER_LABELS: Readonly<Record<string, string>> = {
  ai21: "AI21",
  anthropic: "Anthropic",
  baidu: "Baidu",
  bytedance: "ByteDance",
  cohere: "Cohere",
  deepseek: "DeepSeek",
  google: "Google",
  groq: "Groq",
  "ibm-granite": "IBM Granite",
  liquid: "Liquid",
  "meta-llama": "Meta Llama",
  microsoft: "Microsoft",
  mistralai: "Mistral",
  moonshotai: "Moonshot AI",
  openai: "OpenAI",
  openrouter: "OpenRouter",
  perplexity: "Perplexity",
  qwen: "Qwen",
  xai: "xAI",
  "x-ai": "xAI",
};

// Split a `${instanceId}:${slug}` combobox key back into its pieces. Slugs
// can contain colons (e.g. some vendor model ids), so we only split on the
// first colon — anything after that is the slug.
function splitInstanceModelKey(key: string): { instanceId: ProviderInstanceId; slug: string } {
  const colonIndex = key.indexOf(":");
  if (colonIndex === -1) {
    return { instanceId: key as ProviderInstanceId, slug: "" };
  }
  return {
    instanceId: key.slice(0, colonIndex) as ProviderInstanceId,
    slug: key.slice(colonIndex + 1),
  };
}

function unoModelEstimatedCost(model: Pick<ModelPickerItem, "capabilities">): number | null {
  const cost = model.capabilities?.metadata?.pricing?.estimatedSeriousTaskUsd;
  return typeof cost === "number" && Number.isFinite(cost) ? cost : null;
}

function unoModelMatchesCapability(
  model: Pick<ModelPickerItem, "capabilities">,
  capability: UnoCapabilityFilter,
): boolean {
  return modelMatchesCapabilityFilter(model.capabilities, capability);
}

function modelIsSelectableForCodingAgent(
  model: Pick<ModelPickerItem, "driverKind" | "capabilities">,
  options?: { readonly allowImageGenerationModels?: boolean },
): boolean {
  if (options?.allowImageGenerationModels === true) return true;
  return model.driverKind !== "uno" || !modelCannotRunCodingAgent(model.capabilities);
}

function unoModelTierRank(model: Pick<ModelPickerItem, "capabilities" | "name">): number {
  const tier = model.capabilities?.metadata?.tier;
  return tier === "frontier" || tier === "strong" || tier === "cheap"
    ? UNO_TIER_RANK[tier]
    : Number.POSITIVE_INFINITY;
}

function compareUnoModelsBySortMode(
  sortMode: UnoSortMode,
): (left: ModelPickerItem, right: ModelPickerItem) => number {
  return (left, right) => {
    if (sortMode === "recommended") return 0;
    if (sortMode === "tier") {
      const delta = unoModelTierRank(left) - unoModelTierRank(right);
      return delta === 0 ? left.name.localeCompare(right.name) : delta;
    }
    const leftCost = unoModelEstimatedCost(left);
    const rightCost = unoModelEstimatedCost(right);
    if (leftCost === null && rightCost === null) return left.name.localeCompare(right.name);
    if (leftCost === null) return 1;
    if (rightCost === null) return -1;
    const delta = sortMode === "price-asc" ? leftCost - rightCost : rightCost - leftCost;
    return delta === 0 ? left.name.localeCompare(right.name) : delta;
  };
}

function formatUnoProviderLabel(provider: string): string {
  const normalized = provider.trim().toLowerCase();
  const known = UNO_PROVIDER_LABELS[normalized];
  if (known) return known;
  return provider
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((part) => `${part.slice(0, 1).toUpperCase()}${part.slice(1)}`)
    .join(" ");
}

function formatUnoTierFilterLabel(value: UnoTierFilter): string {
  return UNO_TIER_FILTER_OPTIONS.find((option) => option.value === value)?.label ?? "All tiers";
}

function formatUnoSortModeLabel(value: UnoSortMode): string {
  return UNO_SORT_OPTIONS.find((option) => option.value === value)?.label ?? "Recommended";
}

function formatUnoCapabilityFilterLabel(filters: ReadonlyArray<UnoCapabilityFilter>): string {
  if (filters.length === 0) return "Any";
  if (filters.length === 1) {
    return (
      UNO_CAPABILITY_FILTER_OPTIONS.find((option) => option.value === filters[0])?.label ??
      "Selected"
    );
  }
  if (filters.length === 2) {
    return filters
      .map(
        (filter) =>
          UNO_CAPABILITY_FILTER_OPTIONS.find((option) => option.value === filter)?.label ?? filter,
      )
      .join(" + ");
  }
  return `${filters.length} selected`;
}

export const ModelPickerContent = memo(function ModelPickerContent(props: {
  /** The instance currently selected in the composer (combobox "value"). */
  activeInstanceId: ProviderInstanceId;
  model: string;
  /** Sits in a card shared with the effort column, which draws the frame. */
  docked?: boolean;
  /**
   * When set, the picker is locked to the given driver kind — typically
   * because the user is editing a previously-sent message and can't change
   * which driver served the turn. Multiple instances of the same kind
   * remain selectable (e.g. locked to `codex` still lets the user switch
   * between the default Codex and a custom Codex Personal).
   */
  lockedProvider: ProviderDriverKind | null;
  lockedContinuationGroupKey?: string | null;
  /** A line over the list: what picking here does in a started chat. */
  note?: string | null;
  /**
   * All configured provider instances in display order. Used to render
   * the sidebar (one button per instance) and to resolve display names
   * for the locked-mode header.
   */
  instanceEntries: ReadonlyArray<ProviderInstanceEntry>;
  keybindings?: ResolvedKeybindingsConfig;
  /**
   * Model options per instance. Keyed by `ProviderInstanceId` so the
   * default Codex instance and any custom Codex instances each have their
   * own list (custom instances typically start with the same built-in
   * model set but are free to diverge via customModels).
   */
  modelOptionsByInstance: ReadonlyMap<ProviderInstanceId, ReadonlyArray<ModelEsque>>;
  terminalOpen: boolean;
  allowImageGenerationModels?: boolean;
  /**
   * Install / sign-in jobs for providers that are not ready. Owned by the
   * picker trigger (which outlives this popup) so an install keeps being
   * tracked while the popup is closed.
   */
  setup: HarnessSetupApi;
  /** Machine the install / sign-in runs on. `null` means the primary machine. */
  environmentId: EnvironmentId | null;
  onRequestClose?: () => void;
  onInstanceModelChange: (instanceId: ProviderInstanceId, model: string) => void;
  /** The search box, for a docked column's Left arrow to come back to. */
  searchInputRef?: RefObject<HTMLInputElement | null>;
  /** Docked: Right arrow at the end of the search moves to the effort column. */
  onFocusEffort?: () => void;
}) {
  const {
    keybindings: providedKeybindings,
    modelOptionsByInstance,
    instanceEntries,
    onInstanceModelChange,
    setup,
  } = props;
  const [searchQuery, setSearchQuery] = useState("");
  const ownSearchInputRef = useRef<HTMLInputElement>(null);
  const searchInputRef = props.searchInputRef ?? ownSearchInputRef;
  const listRegionRef = useRef<HTMLDivElement>(null);
  const modelListRef = useRef<LegendListRef | null>(null);
  const highlightedModelKeyRef = useRef<string | null>(null);
  const favorites = useSettings((s) => s.favorites ?? []);
  const [selectedInstanceId, setSelectedInstanceId] = useState<ProviderInstanceId | "favorites">(
    () => {
      if (props.lockedProvider !== null) {
        // When locked, prime the sidebar to the currently-active instance
        // so jumping into the picker keeps the focused instance visible.
        return props.activeInstanceId;
      }
      return favorites.length > 0 ? "favorites" : props.activeInstanceId;
    },
  );
  const keybindings = useMemo<ResolvedKeybindingsConfig>(
    () => providedKeybindings ?? [],
    [providedKeybindings],
  );
  const { updateSettings } = useUpdateSettings();
  const unoTierFilter = useModelPickerFilterStore((state) => state.unoTierFilter);
  const unoCapabilityFilters = useModelPickerFilterStore((state) => state.unoCapabilityFilters);
  const unoProviderFilter = useModelPickerFilterStore((state) => state.unoProviderFilter);
  const unoSortMode = useModelPickerFilterStore((state) => state.unoSortMode);
  const setUnoTierFilter = useModelPickerFilterStore((state) => state.setUnoTierFilter);
  const setUnoCapabilityFilters = useModelPickerFilterStore(
    (state) => state.setUnoCapabilityFilters,
  );
  const setUnoProviderFilter = useModelPickerFilterStore((state) => state.setUnoProviderFilter);
  const setUnoSortMode = useModelPickerFilterStore((state) => state.setUnoSortMode);

  // On a touch screen focus opens the on-screen keyboard right over the list,
  // so there the search waits for a tap.
  const isTouchInput = useMediaQuery({ pointer: "coarse" });
  const focusSearchInput = useCallback(() => {
    if (isTouchInput) return;
    searchInputRef.current?.focus({ preventScroll: true });
  }, [isTouchInput, searchInputRef]);

  const searchTokens = useMemo(() => getModelPickerSearchTokens(searchQuery), [searchQuery]);

  const handleSelectInstance = useCallback(
    (instanceId: ProviderInstanceId | "favorites") => {
      setSelectedInstanceId(instanceId);
      window.requestAnimationFrame(() => {
        focusSearchInput();
      });
    },
    [focusSearchInput],
  );
  // A search result can point at a provider that has no models yet; picking
  // it opens that provider's Install / Sign in pane instead of a model.
  const handleSelectSetupRow = useCallback(
    (instanceId: ProviderInstanceId) => {
      setSearchQuery("");
      handleSelectInstance(instanceId);
    },
    [handleSelectInstance],
  );

  useLayoutEffect(() => {
    focusSearchInput();
    const frame = window.requestAnimationFrame(() => {
      focusSearchInput();
    });
    const timeout = window.setTimeout(() => {
      focusSearchInput();
    }, 0);
    return () => {
      window.cancelAnimationFrame(frame);
      window.clearTimeout(timeout);
    };
  }, [focusSearchInput]);

  // Create a Set for efficient lookup. Favorites are keyed by
  // `${instanceId}:${slug}`; the storage schema widened from ProviderDriverKind
  // to ProviderInstanceId so pre-migration favorites keyed by driver slugs
  // (e.g. `"codex:gpt-5"`) still resolve — the default instance id equals
  // the driver slug.
  const favoritesSet = useMemo(() => {
    return new Set(favorites.map((fav) => providerModelKey(fav.provider, fav.model)));
  }, [favorites]);

  /**
   * Lookup table keyed by `instanceId`. Used for display name + driver
   * kind enrichment and for `ready`/enabled filtering before flattening
   * models into the search list.
   */
  const entryByInstanceId = useMemo(
    () => new Map(instanceEntries.map((entry) => [entry.instanceId, entry])),
    [instanceEntries],
  );
  const matchesLockedProvider = useCallback(
    (entry: Pick<ProviderInstanceEntry, "driverKind" | "continuationGroupKey">): boolean => {
      if (props.lockedProvider === null) return true;
      if (entry.driverKind !== props.lockedProvider) return false;
      if (!props.lockedContinuationGroupKey) return true;
      return entry.continuationGroupKey === props.lockedContinuationGroupKey;
    },
    [props.lockedContinuationGroupKey, props.lockedProvider],
  );

  // What each rail item shows in the content pane: models, an install
  // panel, a sign-in panel, or nothing. Kept apart from the badges below so
  // install-job polling (once a second) does not rebuild the model index.
  const paneKindByInstanceId = useMemo(
    () =>
      new Map(
        instanceEntries.map((entry) => [entry.instanceId, resolveProviderPaneKind(entry)] as const),
      ),
    [instanceEntries],
  );
  const paneStateByInstanceId = useMemo(() => {
    const out = new Map<ProviderInstanceId, ModelPickerSidebarPaneState>();
    for (const entry of instanceEntries) {
      const kind = paneKindByInstanceId.get(entry.instanceId) ?? "blocked";
      out.set(entry.instanceId, {
        kind,
        badge: providerPaneBadgeLabel({ kind, installJob: setup.installJobs[entry.driverKind] }),
      });
    }
    return out;
  }, [instanceEntries, paneKindByInstanceId, setup.installJobs]);
  const readyInstanceSet = useMemo(() => {
    const ready = new Set<ProviderInstanceId>();
    for (const [instanceId, kind] of paneKindByInstanceId) {
      if (kind === "models") {
        ready.add(instanceId);
      }
    }
    return ready;
  }, [paneKindByInstanceId]);
  // Providers the search can surface as "set this up" rows. Locked mode
  // never offers them: the turn already has a working provider.
  const setupEntries = useMemo(
    () =>
      props.lockedProvider !== null
        ? []
        : instanceEntries.filter((entry) => {
            const kind = paneKindByInstanceId.get(entry.instanceId);
            return kind === "install" || kind === "signin";
          }),
    [instanceEntries, paneKindByInstanceId, props.lockedProvider],
  );
  const setupSearchIndexByInstanceId = useMemo(
    () =>
      new Map(
        setupEntries.map((entry) => [
          entry.instanceId,
          createModelPickerSearchIndex({
            name: entry.displayName,
            driverKind: entry.driverKind,
            providerDisplayName: entry.displayName,
          }),
        ]),
      ),
    [setupEntries],
  );

  // Flatten models into a searchable array. One pass over the
  // instance-keyed map; each model carries its instance id + driver kind
  // so the list row can render the right icon and display name without
  // another lookup.
  const flatModels = useMemo(() => {
    const out: ModelPickerItem[] = [];
    for (const [instanceId, models] of modelOptionsByInstance) {
      const entry = entryByInstanceId.get(instanceId);
      if (!entry) {
        // Instance disappeared between renders (configuration change). Skip
        // its models — stale options shouldn't appear in the picker.
        continue;
      }
      if (!readyInstanceSet.has(instanceId)) {
        continue;
      }
      for (const model of models) {
        out.push({
          slug: model.slug,
          name: model.name,
          ...(model.shortName ? { shortName: model.shortName } : {}),
          ...(model.subProvider ? { subProvider: model.subProvider } : {}),
          ...(model.capabilities ? { capabilities: model.capabilities } : {}),
          instanceId,
          driverKind: entry.driverKind,
          instanceDisplayName: entry.displayName,
          ...(entry.accentColor ? { instanceAccentColor: entry.accentColor } : {}),
          ...(entry.continuationGroupKey
            ? { continuationGroupKey: entry.continuationGroupKey }
            : {}),
          searchIndex: createModelPickerSearchIndex({
            name: model.name,
            ...(model.shortName ? { shortName: model.shortName } : {}),
            ...(model.subProvider ? { subProvider: model.subProvider } : {}),
            driverKind: entry.driverKind,
            providerDisplayName: entry.displayName,
          }),
        });
      }
    }
    return out;
  }, [modelOptionsByInstance, entryByInstanceId, readyInstanceSet]);

  const isLocked = props.lockedProvider !== null;
  const isSearching = searchTokens.length > 0;
  const lockedInstanceEntries = useMemo(
    () =>
      props.lockedProvider ? instanceEntries.filter((entry) => matchesLockedProvider(entry)) : [],
    [instanceEntries, matchesLockedProvider, props.lockedProvider],
  );
  const showLockedInstanceSidebar = isLocked && lockedInstanceEntries.length > 1;
  const showSidebar = !isSearching && (!isLocked || showLockedInstanceSidebar);
  // Gemini CLI and the like sit out of the rail until ready or picked
  // (secondaryHarnesses.ts); the search still offers them to set up.
  const sidebarInstanceEntries = useMemo(
    () =>
      showLockedInstanceSidebar
        ? lockedInstanceEntries
        : instanceEntries.filter((entry) =>
            showHarnessUpFront({
              driver: entry.driverKind,
              inUse:
                entry.instanceId === props.activeInstanceId ||
                paneKindByInstanceId.get(entry.instanceId) === "models",
            }),
          ),
    [
      instanceEntries,
      lockedInstanceEntries,
      paneKindByInstanceId,
      props.activeInstanceId,
      showLockedInstanceSidebar,
    ],
  );
  const instanceOrder = useMemo(
    () => instanceEntries.map((entry) => entry.instanceId),
    [instanceEntries],
  );
  const selectedInstanceEntry =
    selectedInstanceId === "favorites" ? null : (entryByInstanceId.get(selectedInstanceId) ?? null);
  // The CLI of this rail item is being updated for a model it can't run yet.
  const updatingForModel = selectedInstanceEntry?.snapshot.updatingForModel ?? null;
  const selectedPaneKind = selectedInstanceEntry
    ? (paneKindByInstanceId.get(selectedInstanceEntry.instanceId) ?? null)
    : null;
  // Install / Sign in replaces the model list for the selected rail item.
  // Searching always shows results instead, so the pane never hides a hit.
  const setupPaneKind =
    !isSearching && (selectedPaneKind === "install" || selectedPaneKind === "signin")
      ? selectedPaneKind
      : null;
  // When the selected provider becomes ready (install or sign-in finished),
  // hand focus back to the search box so the freshly listed models can be
  // picked with the keyboard right away.
  const previousSelectedPaneKindRef = useRef(selectedPaneKind);
  useEffect(() => {
    const previous = previousSelectedPaneKindRef.current;
    previousSelectedPaneKindRef.current = selectedPaneKind;
    if (
      (previous === "install" || previous === "signin") &&
      selectedPaneKind === "models" &&
      !isSearching
    ) {
      window.requestAnimationFrame(() => focusSearchInput());
    }
  }, [focusSearchInput, isSearching, selectedPaneKind]);
  // AI hours: the gateway already keeps the Uno list short — no tier /
  // capability / price filters, no sort, just the groups.
  const unoCurated = useMemo(() => isCuratedUnoModelList(flatModels), [flatModels]);
  const unoPremiumComingSoon = useMemo(() => showUnoPremiumComingSoon(flatModels), [flatModels]);
  // Premium credit left, in the Premium group's heading (AI hours only).
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const hasUnoPremiumGroup = useMemo(
    () =>
      flatModels.some(
        (model) => listsUnoGatewayCatalog(model.driverKind) && unoPickerGroup(model) === "premium",
      ),
    [flatModels],
  );
  const aiStatus = useAiStatus(props.environmentId ?? primaryEnvironmentId, {
    enabled: unoCurated && hasUnoPremiumGroup,
  });
  const unoPremiumHeading = premiumCreditHeading(aiStatus?.premium) ?? UNO_GROUP_LABEL.premium;
  const showUnoGroups =
    unoCurated &&
    !isSearching &&
    listsUnoGatewayCatalog(selectedInstanceEntry?.driverKind) &&
    !isLocked;
  const showUnoFilters =
    !unoCurated &&
    (selectedInstanceEntry?.driverKind === "uno" ||
      (isSearching && flatModels.some((model) => model.driverKind === "uno")));
  const unoProviderOptions = useMemo(
    () =>
      Array.from(
        new Set(
          flatModels
            .filter((model) => model.driverKind === "uno")
            .map((model) => model.subProvider?.trim())
            .filter((value): value is string => Boolean(value)),
        ),
      ).toSorted((left, right) => left.localeCompare(right)),
    [flatModels],
  );
  const unoProviderFilterItems = useMemo(
    () => [
      { value: "all", label: "All providers" },
      ...unoProviderOptions.map((provider) => ({
        value: provider,
        label: formatUnoProviderLabel(provider),
      })),
    ],
    [unoProviderOptions],
  );
  const hasActiveUnoFilters =
    unoProviderFilter !== "all" || unoTierFilter !== "all" || unoCapabilityFilters.length > 0;
  const unoCapabilityCounts = useMemo(() => {
    const counts = new Map<UnoCapabilityFilter, number>(
      UNO_CAPABILITY_FILTER_OPTIONS.map((option) => [option.value, 0] as const),
    );
    for (const model of flatModels) {
      if (model.driverKind !== "uno") continue;
      if (unoProviderFilter !== "all" && model.subProvider !== unoProviderFilter) continue;
      const metadata = model.capabilities?.metadata;
      if (unoTierFilter !== "all" && metadata?.tier !== unoTierFilter) continue;
      for (const option of UNO_CAPABILITY_FILTER_OPTIONS) {
        if (!unoModelMatchesCapability(model, option.value)) continue;
        counts.set(option.value, (counts.get(option.value) ?? 0) + 1);
      }
    }
    return counts;
  }, [flatModels, unoProviderFilter, unoTierFilter]);

  const toggleUnoCapabilityFilter = useCallback(
    (capability: UnoCapabilityFilter) => {
      const current = useModelPickerFilterStore.getState().unoCapabilityFilters;
      setUnoCapabilityFilters(
        current.includes(capability)
          ? current.filter((entry) => entry !== capability)
          : [...current, capability],
      );
    },
    [setUnoCapabilityFilters],
  );

  useEffect(() => {
    if (unoProviderFilter !== "all" && !unoProviderOptions.includes(unoProviderFilter)) {
      setUnoProviderFilter("all");
    }
  }, [setUnoProviderFilter, unoProviderFilter, unoProviderOptions]);

  const matchesUnoFilters = useCallback(
    (model: ModelPickerItem): boolean => {
      // Filters saved before AI hours must not hide the short list.
      if (unoCurated) return true;
      if (model.driverKind !== "uno") {
        return !showUnoFilters || !hasActiveUnoFilters;
      }
      const metadata = model.capabilities?.metadata;
      if (unoTierFilter !== "all" && metadata?.tier !== unoTierFilter) return false;
      if (unoProviderFilter !== "all" && model.subProvider !== unoProviderFilter) return false;
      if (
        unoCapabilityFilters.length > 0 &&
        !unoCapabilityFilters.every((capability) => unoModelMatchesCapability(model, capability))
      ) {
        return false;
      }
      return true;
    },
    [
      hasActiveUnoFilters,
      showUnoFilters,
      unoCapabilityFilters,
      unoCurated,
      unoProviderFilter,
      unoTierFilter,
    ],
  );

  // Filter models based on search query and selected instance
  const filteredModels = useMemo(() => {
    let result = flatModels.filter(matchesUnoFilters);

    // Apply tokenized fuzzy search across the combined provider/model search fields.
    if (searchTokens.length > 0) {
      const rankedMatches = result
        .map((model) => {
          const modelKey = providerModelKey(model.instanceId, model.slug);
          const isFavorite = favoritesSet.has(modelKey);
          return {
            model,
            score: scoreModelPickerSearchIndex(model.searchIndex, searchTokens, { isFavorite }),
            isFavorite,
            tieBreaker: model.searchIndex.tieBreaker,
          };
        })
        .filter(
          (
            rankedModel,
          ): rankedModel is {
            model: ModelPickerItem;
            score: number;
            isFavorite: boolean;
            tieBreaker: string;
          } => rankedModel.score !== null,
        );

      // When searching, we only respect locked provider (by driver kind),
      // ignoring sidebar selection so account-scoped searches can find a
      // model before the user chooses a specific instance rail item.
      if (props.lockedProvider !== null) {
        return rankedMatches
          .filter((rankedModel) => matchesLockedProvider(rankedModel.model))
          .toSorted((a, b) => {
            const scoreDelta = a.score - b.score;
            if (scoreDelta !== 0) {
              return scoreDelta;
            }
            if (a.isFavorite !== b.isFavorite) {
              return a.isFavorite ? -1 : 1;
            }
            return a.tieBreaker.localeCompare(b.tieBreaker);
          })
          .map((rankedModel) => rankedModel.model);
      }

      return rankedMatches
        .toSorted((a, b) => {
          const scoreDelta = a.score - b.score;
          if (scoreDelta !== 0) {
            return scoreDelta;
          }
          if (a.isFavorite !== b.isFavorite) {
            return a.isFavorite ? -1 : 1;
          }
          return a.tieBreaker.localeCompare(b.tieBreaker);
        })
        .map((rankedModel) => rankedModel.model);
    }

    if (props.lockedProvider !== null) {
      result = result.filter((m) => matchesLockedProvider(m));
      if (showLockedInstanceSidebar) {
        result = result.filter((m) => m.instanceId === selectedInstanceId);
      }
    } else if (selectedInstanceId === "favorites") {
      result = result.filter((m) => favoritesSet.has(providerModelKey(m.instanceId, m.slug)));
    } else {
      result = result.filter((m) => m.instanceId === selectedInstanceId);
    }

    const sorted = sortProviderModelItems(result, {
      favoriteModelKeys: favoritesSet,
      groupFavorites: selectedInstanceId !== "favorites",
      instanceOrder: selectedInstanceId === "favorites" ? instanceOrder : [],
    });
    if (showUnoGroups) {
      // Group order (stable inside a group: the server's Smart, Fast, …).
      const rank = (model: ModelPickerItem) => {
        const group = unoPickerGroup(model);
        return group === null ? UNO_GROUP_ORDER.length : UNO_GROUP_ORDER.indexOf(group);
      };
      return sorted.toSorted((left, right) => rank(left) - rank(right));
    }
    if (!showUnoFilters || unoSortMode === "recommended") {
      return sorted;
    }
    const compareUnoModels = compareUnoModelsBySortMode(unoSortMode);
    return sorted.toSorted((left, right) => {
      if (left.driverKind !== "uno" || right.driverKind !== "uno") return 0;
      return compareUnoModels(left, right);
    });
  }, [
    favoritesSet,
    flatModels,
    instanceOrder,
    matchesLockedProvider,
    props.lockedProvider,
    searchTokens,
    showLockedInstanceSidebar,
    selectedInstanceId,
    matchesUnoFilters,
    showUnoFilters,
    showUnoGroups,
    unoSortMode,
  ]);

  // Not-ready providers matching the search, appended after the model hits.
  const filteredSetupKeys = useMemo((): string[] => {
    if (searchTokens.length === 0) return [];
    return setupEntries
      .map((entry) => {
        const searchIndex = setupSearchIndexByInstanceId.get(entry.instanceId);
        const score = searchIndex
          ? scoreModelPickerSearchIndex(searchIndex, searchTokens, { isFavorite: false })
          : null;
        return { entry, score };
      })
      .filter(
        (ranked): ranked is { entry: ProviderInstanceEntry; score: number } =>
          ranked.score !== null,
      )
      .toSorted((a, b) => a.score - b.score)
      .map((ranked) => providerSetupKey(ranked.entry.instanceId));
  }, [searchTokens, setupEntries, setupSearchIndexByInstanceId]);

  const handleModelSelect = useCallback(
    (modelSlug: string, instanceId: ProviderInstanceId) => {
      const options = modelOptionsByInstance.get(instanceId);
      if (!options) {
        return;
      }
      const entry = entryByInstanceId.get(instanceId);
      if (!entry) {
        return;
      }
      const requestedModel = options.find((option) => option.slug === modelSlug);
      if (
        requestedModel &&
        entry.driverKind === "uno" &&
        modelCannotRunCodingAgent(requestedModel.capabilities) &&
        props.allowImageGenerationModels !== true
      ) {
        return;
      }
      // `resolveSelectableModel` uses the driver kind for normalization
      // (slug casing etc.). Custom instances share their driver's
      // normalization rules, so pass the driver kind here.
      const resolvedModel = resolveSelectableModel(entry.driverKind, modelSlug, options);
      if (resolvedModel) {
        const selectedModel = options.find((option) => option.slug === resolvedModel);
        if (
          selectedModel &&
          entry.driverKind === "uno" &&
          modelCannotRunCodingAgent(selectedModel.capabilities) &&
          props.allowImageGenerationModels !== true
        ) {
          return;
        }
        onInstanceModelChange(instanceId, resolvedModel);
        const route = selectedModel?.capabilities?.metadata?.defaultRoute;
        if (entry.driverKind === "uno" && (route === "default" || route === "russia")) {
          updateSettings({ unoLastModelRoute: route });
        }
      }
    },
    [
      entryByInstanceId,
      modelOptionsByInstance,
      onInstanceModelChange,
      props.allowImageGenerationModels,
      updateSettings,
    ],
  );

  const toggleFavorite = useCallback(
    (instanceId: ProviderInstanceId, model: string) => {
      const newFavorites = [...favorites];
      const index = newFavorites.findIndex((f) => f.provider === instanceId && f.model === model);
      if (index >= 0) {
        newFavorites.splice(index, 1);
      } else {
        newFavorites.push({ provider: instanceId, model });
      }
      updateSettings({ favorites: newFavorites });
    },
    [favorites, updateSettings],
  );

  const LockedProviderIcon =
    isLocked && props.lockedProvider ? PROVIDER_ICON_BY_PROVIDER[props.lockedProvider] : null;
  // Header label for locked mode. Use the active instance's displayName
  // when the lock narrows to exactly one instance (so "Codex Personal"
  // shows instead of the generic driver label); fall back to the first
  // matching entry otherwise.
  const lockedHeaderLabel = useMemo(() => {
    if (!isLocked || !props.lockedProvider) return null;
    const matches = instanceEntries.filter((entry) => matchesLockedProvider(entry));
    if (matches.length === 0) return null;
    const active = matches.find((entry) => entry.instanceId === props.activeInstanceId);
    return (active ?? matches[0])?.displayName ?? null;
  }, [
    isLocked,
    matchesLockedProvider,
    props.lockedProvider,
    props.activeInstanceId,
    instanceEntries,
  ]);
  const modelJumpCommandByKey = useMemo(() => {
    const mapping = new Map<
      string,
      NonNullable<ReturnType<typeof modelPickerJumpCommandForIndex>>
    >();
    for (const [visibleModelIndex, model] of filteredModels
      .filter((model) =>
        modelIsSelectableForCodingAgent(model, {
          allowImageGenerationModels: props.allowImageGenerationModels === true,
        }),
      )
      .entries()) {
      const jumpCommand = modelPickerJumpCommandForIndex(visibleModelIndex);
      if (!jumpCommand) {
        return mapping;
      }
      mapping.set(`${model.instanceId}:${model.slug}`, jumpCommand);
    }
    return mapping;
  }, [filteredModels, props.allowImageGenerationModels]);
  const modelJumpModelKeys = useMemo(
    () => [...modelJumpCommandByKey.keys()],
    [modelJumpCommandByKey],
  );
  const allModelKeys = useMemo(
    (): string[] => [
      ...flatModels.map((model) => `${model.instanceId}:${model.slug}`),
      ...setupEntries.map((entry) => providerSetupKey(entry.instanceId)),
    ],
    [flatModels, setupEntries],
  );
  const filteredModelKeys = useMemo(
    (): string[] => [
      ...filteredModels.map((model) => `${model.instanceId}:${model.slug}`),
      ...filteredSetupKeys,
    ],
    [filteredModels, filteredSetupKeys],
  );
  const filteredModelByKey = useMemo(
    (): ReadonlyMap<string, ModelPickerItem> =>
      new Map(filteredModels.map((model) => [`${model.instanceId}:${model.slug}`, model] as const)),
    [filteredModels],
  );
  const shouldVirtualizeModelList =
    !showUnoGroups && filteredModelKeys.length > MODEL_PICKER_VIRTUALIZE_THRESHOLD;
  const modelJumpShortcutContext = useMemo(
    () =>
      ({
        terminalFocus: false,
        terminalOpen: props.terminalOpen,
        modelPickerOpen: true,
      }) as const,
    [props.terminalOpen],
  );
  const modelJumpLabelByKey = useMemo((): ReadonlyMap<string, string> => {
    if (modelJumpCommandByKey.size === 0) {
      return EMPTY_MODEL_JUMP_LABELS;
    }
    const shortcutLabelOptions = {
      platform: navigator.platform,
      context: modelJumpShortcutContext,
    };
    const mapping = new Map<string, string>();
    for (const [modelKey, command] of modelJumpCommandByKey) {
      const label = shortcutLabelForCommand(keybindings, command, shortcutLabelOptions);
      if (label) {
        mapping.set(modelKey, label);
      }
    }
    return mapping.size > 0 ? mapping : EMPTY_MODEL_JUMP_LABELS;
  }, [keybindings, modelJumpCommandByKey, modelJumpShortcutContext]);

  useEffect(() => {
    const onWindowKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat) {
        return;
      }

      const command = resolveShortcutCommand(event, keybindings, {
        platform: navigator.platform,
        context: modelJumpShortcutContext,
      });
      const jumpIndex = modelPickerJumpIndexFromCommand(command ?? "");
      if (jumpIndex === null) {
        return;
      }

      const targetModelKey = modelJumpModelKeys[jumpIndex];
      if (!targetModelKey) {
        return;
      }
      const { instanceId, slug } = splitInstanceModelKey(targetModelKey);
      event.preventDefault();
      event.stopPropagation();
      handleModelSelect(slug, instanceId);
    };

    window.addEventListener("keydown", onWindowKeyDown, true);

    return () => {
      window.removeEventListener("keydown", onWindowKeyDown, true);
    };
  }, [handleModelSelect, keybindings, modelJumpModelKeys, modelJumpShortcutContext]);

  useEffect(() => {
    if (!shouldVirtualizeModelList) {
      return;
    }
    modelListRef.current?.scrollToOffset?.({ offset: 0, animated: false });
  }, [filteredModelKeys, shouldVirtualizeModelList]);

  useLayoutEffect(() => {
    if (shouldVirtualizeModelList) {
      return;
    }
    const listRegion = listRegionRef.current;
    if (!listRegion) {
      return;
    }

    let cancelled = false;
    let frame = 0;
    let nestedFrame = 0;
    let timeout = 0;

    const measureScrollArea = () => {
      if (cancelled) {
        return;
      }
      const viewport = listRegion.querySelector<HTMLElement>('[data-slot="scroll-area-viewport"]');
      if (!viewport || viewport.scrollHeight <= viewport.clientHeight) {
        return;
      }
      const originalScrollTop = viewport.scrollTop;
      const maxScrollTop = viewport.scrollHeight - viewport.clientHeight;
      if (maxScrollTop <= 0) {
        return;
      }
      viewport.scrollTop = Math.min(originalScrollTop + 1, maxScrollTop);
      viewport.scrollTop = originalScrollTop;
    };

    queueMicrotask(measureScrollArea);
    frame = window.requestAnimationFrame(() => {
      measureScrollArea();
      nestedFrame = window.requestAnimationFrame(measureScrollArea);
    });
    timeout = window.setTimeout(measureScrollArea, 0);

    return () => {
      cancelled = true;
      window.cancelAnimationFrame(frame);
      window.cancelAnimationFrame(nestedFrame);
      window.clearTimeout(timeout);
    };
  }, [filteredModelKeys, shouldVirtualizeModelList]);

  // A second instance of a driver (or a colored one) gets a badge on its logo, as on the rail.
  const badgedInstanceIds = useMemo(() => {
    const counts = new Map<string, number>();
    for (const entry of instanceEntries) {
      counts.set(entry.driverKind, (counts.get(entry.driverKind) ?? 0) + 1);
    }
    return new Set(
      instanceEntries
        .filter((entry) => entry.accentColor || (counts.get(entry.driverKind) ?? 0) > 1)
        .map((entry) => entry.instanceId),
    );
  }, [instanceEntries]);

  const renderModelRow = useCallback(
    (modelKey: string, index: number) => {
      const setupInstanceId = parseProviderSetupKey(modelKey);
      if (setupInstanceId !== null) {
        const entry = entryByInstanceId.get(setupInstanceId);
        const badge = paneStateByInstanceId.get(setupInstanceId)?.badge;
        if (!entry || !badge) {
          return null;
        }
        return <ProviderSetupListRow key={modelKey} index={index} entry={entry} badge={badge} />;
      }
      const model = filteredModelByKey.get(modelKey);
      if (!model) {
        return null;
      }
      const disabledReason = modelIsSelectableForCodingAgent(model, {
        allowImageGenerationModels: props.allowImageGenerationModels === true,
      })
        ? null
        : "This model cannot run Build or Plan turns because it does not support tools.";
      return (
        <ModelListRow
          key={modelKey}
          index={index}
          model={model}
          instanceId={model.instanceId}
          driverKind={model.driverKind}
          providerDisplayName={model.instanceDisplayName}
          providerAccentColor={model.instanceAccentColor}
          providerIconText={entryByInstanceId.get(model.instanceId)?.iconText}
          showInstanceBadge={badgedInstanceIds.has(model.instanceId)}
          isFavorite={favoritesSet.has(modelKey)}
          favoriteStarOnHover={selectedInstanceId === "favorites" && searchQuery.length === 0}
          isSelected={model.instanceId === props.activeInstanceId && model.slug === props.model}
          useTriggerLabel={isLocked && !showLockedInstanceSidebar}
          showNewBadge={isModelPickerNewModel(model.driverKind, model.slug)}
          jumpLabel={modelJumpLabelByKey.get(modelKey) ?? null}
          disabled={disabledReason !== null}
          disabledReason={disabledReason}
          onToggleFavorite={() => toggleFavorite(model.instanceId, model.slug)}
        />
      );
    },
    [
      badgedInstanceIds,
      entryByInstanceId,
      favoritesSet,
      filteredModelByKey,
      isLocked,
      modelJumpLabelByKey,
      paneStateByInstanceId,
      props.activeInstanceId,
      props.allowImageGenerationModels,
      props.model,
      searchQuery.length,
      selectedInstanceId,
      showLockedInstanceSidebar,
      toggleFavorite,
    ],
  );

  // AI hours: headings between the groups, and "Upload your own model →"
  // closing the list. Rows keep their combobox index (headings are not items).
  const renderGroupedUnoRows = () => {
    const rows: ReactNode[] = [];
    let previous: UnoPickerGroup | null | undefined;
    filteredModelKeys.forEach((modelKey, index) => {
      const model = filteredModelByKey.get(modelKey);
      const group = model ? unoPickerGroup(model) : null;
      if (previous === "premium" && group !== "premium" && unoPremiumComingSoon) {
        rows.push(<UnoPremiumComingSoon key="premium-coming-soon" />);
      }
      if (group !== previous && group !== null) {
        rows.push(
          <UnoGroupHeading
            key={`group:${group}`}
            label={group === "premium" ? unoPremiumHeading : UNO_GROUP_LABEL[group]}
          />,
        );
      }
      previous = group;
      rows.push(renderModelRow(modelKey, index));
    });
    if (previous === "premium" && unoPremiumComingSoon) {
      rows.push(<UnoPremiumComingSoon key="premium-coming-soon" />);
    }
    if (previous !== "custom") {
      rows.push(<UnoGroupHeading key="group:custom" label={UNO_GROUP_LABEL.custom} />);
    }
    rows.push(
      <a
        key="upload-model"
        href={UNO_UPLOAD_MODEL_URL}
        target="_blank"
        rel="noopener noreferrer"
        className="block rounded px-3 py-2 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
        data-testid="model-picker-upload-model"
      >
        Upload your own model →
      </a>,
    );
    return rows;
  };

  return (
    <TooltipProvider delay={0}>
      <div
        className={cn(
          "relative flex h-screen max-h-86.5 w-screen max-w-90 overflow-hidden rounded-lg border bg-popover not-dark:bg-clip-padding text-popover-foreground shadow-lg/5 before:pointer-events-none before:absolute before:inset-0 before:rounded-[calc(var(--radius-lg)-1px)] before:shadow-[0_1px_--theme(--color-black/4%)] dark:before:shadow-[0_-1px_--theme(--color-white/6%)]",
          props.docked
            ? "h-full max-h-none rounded-none border-0 shadow-none before:hidden max-sm:h-56 max-sm:w-full max-sm:max-w-none"
            : undefined,
          isLocked && !showLockedInstanceSidebar ? "flex-col" : "flex-row",
        )}
        data-model-picker-content="true"
      >
        {/* Locked provider header (only shown in locked mode) */}
        {isLocked && !showLockedInstanceSidebar && LockedProviderIcon && lockedHeaderLabel && (
          <div className="flex items-center gap-2 px-4 py-3 border-b">
            <LockedProviderIcon className="size-5 shrink-0" />
            <span className="font-medium text-sm">{lockedHeaderLabel}</span>
          </div>
        )}

        {/* Sidebar (only in unlocked mode) */}
        {showSidebar && (
          <ModelPickerSidebar
            selectedInstanceId={selectedInstanceId}
            onSelectInstance={handleSelectInstance}
            instanceEntries={sidebarInstanceEntries}
            showFavorites={!isLocked}
            paneStateByInstanceId={paneStateByInstanceId}
          />
        )}

        {/* Main content area */}
        <Combobox
          inline
          items={allModelKeys}
          filteredItems={filteredModelKeys}
          filter={null}
          autoHighlight
          virtualized={shouldVirtualizeModelList}
          open
          value={`${props.activeInstanceId}:${props.model}`}
          onItemHighlighted={(modelKey, eventDetails) => {
            highlightedModelKeyRef.current = typeof modelKey === "string" ? modelKey : null;
            if (
              shouldVirtualizeModelList &&
              eventDetails.reason === "keyboard" &&
              eventDetails.index >= 0
            ) {
              modelListRef.current?.scrollIndexIntoView?.({
                index: eventDetails.index,
                animated: false,
              });
            }
          }}
          onValueChange={(modelKey) => {
            if (typeof modelKey !== "string") {
              return;
            }
            const setupInstanceId = parseProviderSetupKey(modelKey);
            if (setupInstanceId !== null) {
              handleSelectSetupRow(setupInstanceId);
              return;
            }
            const { instanceId, slug } = splitInstanceModelKey(modelKey);
            handleModelSelect(slug, instanceId);
          }}
        >
          <div
            className={cn(
              "flex min-h-0 flex-1 flex-col overflow-hidden bg-muted/40",
              isLocked && !showLockedInstanceSidebar
                ? "min-w-0"
                : showSidebar && "border-l border-border/70",
            )}
          >
            {/* Search: T3's underlined row (upstream `ComboboxSearchInput`), level with the column's header. */}
            <div className="shrink-0 px-3 pt-2.5">
              <div className="relative flex -translate-y-px items-center gap-1 border-b border-border/70 pb-1.5 transition-colors focus-within:border-ring">
                <SearchIcon
                  aria-hidden="true"
                  className="pointer-events-none absolute top-1.5 left-0 size-4 shrink-0 text-muted-foreground/55"
                />
                <ComboboxInput
                  ref={searchInputRef}
                  className="min-w-0 flex-1 [&_input]:h-6.5 [&_input]:ps-5 [&_input]:font-sans [&_input]:leading-6.5"
                  inputClassName="rounded-none bg-transparent text-sm"
                  placeholder="Search models..."
                  showTrigger={false}
                  unstyled
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing || e.keyCode === 229) {
                      (
                        e as typeof e & { preventBaseUIHandler?: () => void }
                      ).preventBaseUIHandler?.();
                      e.stopPropagation();
                      return;
                    }
                    if (e.key === "Escape") {
                      e.preventDefault();
                      e.stopPropagation();
                      props.onRequestClose?.();
                      return;
                    }
                    if (
                      showSidebar &&
                      !e.altKey &&
                      !e.ctrlKey &&
                      !e.metaKey &&
                      ((e.key === "ArrowLeft" && !e.shiftKey && searchQuery.length === 0) ||
                        (e.key === "Tab" && e.shiftKey))
                    ) {
                      const sidebar = e.currentTarget
                        .closest("[data-model-picker-content]")
                        ?.querySelector("[data-model-picker-sidebar]");
                      const button =
                        sidebar?.querySelector<HTMLButtonElement>(
                          'button[aria-pressed="true"]:not(:disabled)',
                        ) ?? sidebar?.querySelector<HTMLButtonElement>("button:not(:disabled)");
                      if (button) {
                        e.preventDefault();
                        e.stopPropagation();
                        button.focus();
                        return;
                      }
                    }
                    if (
                      props.onFocusEffort &&
                      e.key === "ArrowRight" &&
                      !e.altKey &&
                      !e.ctrlKey &&
                      !e.metaKey &&
                      !e.shiftKey &&
                      e.currentTarget.selectionStart === searchQuery.length
                    ) {
                      e.preventDefault();
                      e.stopPropagation();
                      // The column shows the selected model's levels, so a highlighted model is
                      // picked first; the popup then moves focus to that model's levels.
                      const highlighted = highlightedModelKeyRef.current;
                      const activeKey = `${props.activeInstanceId}:${props.model}`;
                      if (
                        highlighted &&
                        highlighted !== activeKey &&
                        parseProviderSetupKey(highlighted) === null
                      ) {
                        const { instanceId, slug } = splitInstanceModelKey(highlighted);
                        handleModelSelect(slug, instanceId);
                        return;
                      }
                      props.onFocusEffort();
                      return;
                    }
                    if (e.key === "Enter" && highlightedModelKeyRef.current) {
                      (
                        e as typeof e & { preventBaseUIHandler?: () => void }
                      ).preventBaseUIHandler?.();
                      e.preventDefault();
                      e.stopPropagation();
                      const setupInstanceId = parseProviderSetupKey(highlightedModelKeyRef.current);
                      if (setupInstanceId !== null) {
                        handleSelectSetupRow(setupInstanceId);
                        return;
                      }
                      const { instanceId, slug } = splitInstanceModelKey(
                        highlightedModelKeyRef.current,
                      );
                      handleModelSelect(slug, instanceId);
                      return;
                    }
                    e.stopPropagation();
                  }}
                  onMouseDown={(e) => e.stopPropagation()}
                  onTouchStart={(e) => e.stopPropagation()}
                  size="sm"
                />
                {/* "Model" explained in place: the picker is the first screen where the word appears. */}
                <Explain term="model" className="shrink-0" />
              </div>
              {/* Under the search, so its rule stays level with the column's header. */}
              {props.note ? (
                <p
                  className="pt-2 text-[11px] leading-snug text-muted-foreground"
                  data-testid="model-picker-note"
                >
                  {props.note}
                </p>
              ) : null}
              {updatingForModel ? (
                <p
                  className="flex items-center gap-1.5 pt-2 text-2xs leading-snug text-muted-foreground"
                  data-testid="model-picker-updating"
                >
                  <Spinner className="size-3 shrink-0" />
                  Updating. {updatingForModel} shows up here by itself.
                </p>
              ) : null}
              {showUnoFilters ? (
                <div className="mt-2 grid grid-cols-2 gap-1.5 text-[10px]">
                  <Select
                    modal={false}
                    value={unoProviderFilter}
                    onValueChange={(value) => {
                      if (typeof value === "string") {
                        setUnoProviderFilter(value);
                      }
                    }}
                    items={unoProviderFilterItems}
                  >
                    <SelectTrigger
                      size="xs"
                      className={cn(
                        "h-7 min-w-0 border-border/70 text-[10px] text-muted-foreground",
                        unoProviderFilter !== "all" &&
                          "border-foreground/30 bg-muted text-foreground",
                      )}
                      aria-label="Provider filter"
                    >
                      <span className="min-w-0 truncate">
                        <span className="text-muted-foreground/70">Provider</span>{" "}
                        {unoProviderFilter === "all"
                          ? "All"
                          : formatUnoProviderLabel(unoProviderFilter)}
                      </span>
                    </SelectTrigger>
                    <SelectPopup className="max-h-72">
                      <SelectGroup>
                        <SelectGroupLabel>Provider</SelectGroupLabel>
                        <SelectItem value="all">All providers</SelectItem>
                        {unoProviderOptions.map((provider) => (
                          <SelectItem key={provider} value={provider}>
                            {formatUnoProviderLabel(provider)}
                          </SelectItem>
                        ))}
                      </SelectGroup>
                    </SelectPopup>
                  </Select>

                  <Menu>
                    <MenuTrigger
                      render={
                        <Button
                          size="xs"
                          variant="outline"
                          className={cn(
                            "h-7 min-w-0 justify-start border-border/70 px-2 text-[10px] text-muted-foreground",
                            unoCapabilityFilters.length > 0 &&
                              "border-foreground/30 bg-muted text-foreground",
                          )}
                          aria-label="Capabilities filter"
                        />
                      }
                    >
                      <span className="min-w-0 truncate">
                        <span className="text-muted-foreground/70">Capabilities</span>{" "}
                        {formatUnoCapabilityFilterLabel(unoCapabilityFilters)}
                      </span>
                    </MenuTrigger>
                    <MenuPopup align="start" className="w-52">
                      <MenuItem onClick={() => setUnoCapabilityFilters([])}>
                        Any capabilities
                      </MenuItem>
                      <MenuSeparator />
                      {UNO_CAPABILITY_FILTER_OPTIONS.map((option) => {
                        const count = unoCapabilityCounts.get(option.value) ?? 0;
                        const checked = unoCapabilityFilters.includes(option.value);
                        return (
                          <MenuCheckboxItem
                            key={option.value}
                            checked={checked}
                            disabled={count === 0 && !checked}
                            onCheckedChange={() => toggleUnoCapabilityFilter(option.value)}
                          >
                            <span className="flex min-w-0 items-center justify-between gap-3">
                              <span className="truncate">{option.label}</span>
                              <span
                                className={cn(
                                  "shrink-0 text-xs tabular-nums text-muted-foreground/65",
                                  checked && "text-foreground",
                                )}
                              >
                                {count}
                              </span>
                            </span>
                          </MenuCheckboxItem>
                        );
                      })}
                    </MenuPopup>
                  </Menu>

                  <Select
                    modal={false}
                    value={unoTierFilter}
                    onValueChange={(value) => {
                      if (
                        value === "all" ||
                        value === "frontier" ||
                        value === "strong" ||
                        value === "cheap"
                      ) {
                        setUnoTierFilter(value);
                      }
                    }}
                    items={UNO_TIER_FILTER_OPTIONS}
                  >
                    <SelectTrigger
                      size="xs"
                      className={cn(
                        "h-7 min-w-0 border-border/70 text-[10px] text-muted-foreground",
                        unoTierFilter !== "all" && "border-foreground/30 bg-muted text-foreground",
                      )}
                      aria-label="Tier filter"
                    >
                      <span className="min-w-0 truncate">
                        <span className="text-muted-foreground/70">Tier</span>{" "}
                        {formatUnoTierFilterLabel(unoTierFilter)}
                      </span>
                    </SelectTrigger>
                    <SelectPopup>
                      <SelectGroup>
                        <SelectGroupLabel>Tier</SelectGroupLabel>
                        {UNO_TIER_FILTER_OPTIONS.map((option) => (
                          <SelectItem key={option.value} value={option.value}>
                            {option.label}
                          </SelectItem>
                        ))}
                      </SelectGroup>
                    </SelectPopup>
                  </Select>

                  <Select
                    modal={false}
                    value={unoSortMode}
                    onValueChange={(value) => {
                      if (
                        value === "recommended" ||
                        value === "price-asc" ||
                        value === "price-desc" ||
                        value === "tier"
                      ) {
                        setUnoSortMode(value);
                      }
                    }}
                    items={UNO_SORT_OPTIONS}
                  >
                    <SelectTrigger
                      size="xs"
                      className={cn(
                        "h-7 min-w-0 border-border/70 text-[10px] text-muted-foreground",
                        unoSortMode !== "recommended" &&
                          "border-foreground/30 bg-muted text-foreground",
                      )}
                      aria-label="Sort models"
                    >
                      <span className="min-w-0 truncate">
                        <span className="text-muted-foreground/70">Sort</span>{" "}
                        {formatUnoSortModeLabel(unoSortMode)}
                      </span>
                    </SelectTrigger>
                    <SelectPopup>
                      <SelectGroup>
                        <SelectGroupLabel>Sort</SelectGroupLabel>
                        {UNO_SORT_OPTIONS.map((option) => (
                          <SelectItem key={option.value} value={option.value}>
                            {option.label}
                          </SelectItem>
                        ))}
                      </SelectGroup>
                    </SelectPopup>
                  </Select>
                </div>
              ) : null}
            </div>

            {/* Install / Sign in pane, or the model list */}
            {setupPaneKind !== null && selectedInstanceEntry ? (
              <ProviderSetupPane
                entry={selectedInstanceEntry}
                kind={setupPaneKind}
                setup={setup}
                environmentId={props.environmentId}
              />
            ) : null}
            <div
              ref={listRegionRef}
              className={cn("relative min-h-0 flex-1", setupPaneKind !== null && "hidden")}
            >
              {shouldVirtualizeModelList ? (
                <ComboboxListVirtualized className="model-picker-list size-full px-2 py-1.5">
                  <LegendList<string>
                    ref={modelListRef}
                    data={filteredModelKeys}
                    keyExtractor={(modelKey) => modelKey}
                    renderItem={({ item, index }) => renderModelRow(item, index)}
                    estimatedItemSize={32}
                    drawDistance={512}
                    style={{ height: "100%" }}
                  />
                </ComboboxListVirtualized>
              ) : (
                <ComboboxList className="model-picker-list flex size-full flex-col gap-0.5 not-empty:px-2 not-empty:py-1.5 [&>*]:shrink-0">
                  {showUnoGroups
                    ? renderGroupedUnoRows()
                    : filteredModelKeys.map((modelKey, index) => renderModelRow(modelKey, index))}
                </ComboboxList>
              )}
            </div>
            {setupPaneKind === null ? (
              <ComboboxEmpty className="not-empty:py-6 empty:h-0 text-xs font-normal leading-snug">
                No models found
              </ComboboxEmpty>
            ) : null}
          </div>
        </Combobox>
      </div>
    </TooltipProvider>
  );
});

/** Not a model row: no hover, no click, not a combobox item. */
function UnoPremiumComingSoon() {
  return (
    <div
      className="px-3 py-1.5 text-xs text-muted-foreground/70 select-none"
      role="note"
      aria-disabled="true"
      data-testid="model-picker-premium-coming-soon"
    >
      {UNO_PREMIUM_COMING_SOON_TEXT}
    </div>
  );
}

function UnoGroupHeading(props: { label: string }) {
  return (
    <div
      className="px-3 pt-2.5 pb-1 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground/70"
      role="presentation"
    >
      {props.label}
    </div>
  );
}
