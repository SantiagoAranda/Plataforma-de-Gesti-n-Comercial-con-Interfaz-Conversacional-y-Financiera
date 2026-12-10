"use client";
import { formatDuration } from "@/src/lib/formatters";
import { requiresItemAppointment } from "@/src/lib/itemAppointment";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useParams, useSearchParams, useRouter } from "next/navigation";
import Image from "next/image";
import {
  ArrowLeft,
  ArrowRight,
  ChevronLeft,
  ChevronRight,
  FileText,
  Store,
  Building2,
  Plus,
  Search,
  ShoppingBag,
  User,
  X,
  MapPin,
  Share2,
  CalendarDays,
} from "lucide-react";
import toast from "react-hot-toast";
import ReservationDrawer from "@/src/components/reservations/ReservationDrawer";
import AppointmentLookupModal from "@/src/components/reservations/AppointmentLookupModal";
import { formatLocalDateKey } from "@/src/lib/datetime";
import { formatPriceInput, generateCreationId } from "@/src/lib/itemHelpers";
import { Footer, FooterConfig, FooterPhone, FooterSocial, formatFooterPhone } from "@/src/components/layout/Footer";
import { getItemBadges, getContrastColor } from "@/src/lib/itemBadges";
import type { BuyerFiscalContext, TaxPreviewResponse } from "@/src/lib/tax/api";
import { publicPrice, publicPriceLabel, publicLinePrice, consultationUrl } from "@/src/lib/publicCatalog";
import { normalizePublicTaxPreview } from "@/src/lib/tax/publicPreview";
import { toggleBuyerFiscalFlag } from "@/src/components/sales/SaleTaxPanel";

import { readBusinessProfile } from "@/src/lib/businessProfile";
import { cn } from "@/src/lib/utils";
import PhoneSelector from "@/src/components/shared/PhoneSelector";
import MunicipalitySelect from "@/src/components/shared/MunicipalitySelect";
import CartSummary from "@/src/components/shared/CartSummary";
import LoginReturnHint from "@/src/components/store/LoginReturnHint";
import NavigationTransitionBackdrop from "@/src/components/shared/NavigationTransitionBackdrop";
import { useInteractiveHorizontalNavigation } from "@/src/hooks/useInteractiveHorizontalNavigation";

function getNavigationSettleDuration(velocity: number) {
  const speed = Math.abs(velocity);
  if (speed >= 1.2) return 140;
  if (speed >= 0.8) return 190;
  if (speed >= 0.45) return 240;
  return 320;
}

const formatPrice = (value: number) => {
  const safe = Number.isFinite(value) ? value : 0;
  if (safe % 1 === 0) {
    return formatPriceInput(safe.toFixed(0));
  }
  const formatted = safe.toFixed(2).replace(".", ",");
  if (formatted.endsWith(",00") || formatted.endsWith(",0")) {
    return formatPriceInput(formatted.split(",")[0]);
  }
  return formatPriceInput(formatted);
};

const formatCop = (value: number) => {
  const safeValue = Number.isFinite(value) ? value : 0;
  const hasDecimals = safeValue % 1 !== 0;
  const formatted = new Intl.NumberFormat("es-CO", {
    style: "currency",
    currency: "COP",
    maximumFractionDigits: hasDecimals ? 2 : 0,
    minimumFractionDigits: hasDecimals ? 2 : 0,
  }).format(safeValue);
  return formatted.replace("COP", "$").replace(/\s+/g, "");
};

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:3001";

async function readApiError(res: Response) {
  const fallback = "No se pudo confirmar el pedido.";
  let raw = "";

  try {
    raw = await res.text();
  } catch {
    return fallback;
  }

  if (!raw.trim()) return fallback;

  try {
    const payload = JSON.parse(raw);
    const message =
      payload?.message ??
      payload?.error ??
      payload?.details?.message ??
      payload?.details?.error;
    if (Array.isArray(message)) return message.join(" | ");
    if (typeof message === "string" && message.trim()) return message;
  } catch {
    return raw;
  }

  return fallback;
}

type ItemType = "PRODUCT" | "SERVICE";

type PublicRecipeLine = {
  ingredientId: string;
  quantityRequired: number;
  isOptional: boolean;
  ingredient?: {
    id: string;
    name: string;
  } | null;
};

type OptionAction = "SELECT" | "ADD" | "REMOVE";

type OptionSelection = {
  groupId: string;
  optionId: string;
  action: OptionAction;
};

type PublicOption = {
  id: string;
  groupId: string;
  name: string;
  description?: string | null;
  targetType: "NONE" | "INGREDIENT" | "ITEM";
  priceDelta: number | null;
  selectedByDefault: boolean;
  removable: boolean;
  sortOrder: number;
  hasStock?: boolean;
  availabilityStatus?: "AVAILABLE" | "OUT_OF_STOCK" | "UNAVAILABLE";
};

type PublicOptionGroup = {
  id: string;
  title: string;
  description?: string | null;
  required: boolean;
  minSelections: number;
  maxSelections?: number | null;
  quantityMode: "FIXED_PER_OPTION" | "SHARED_TOTAL" | "NO_QUANTITY";
  sortOrder: number;
  options: PublicOption[];
};

type Item = {
  requiresAppointment?: boolean;
  id: string;
  name: string;
  price: number | null;
  publishWithoutPrice?: boolean;
  type: ItemType;
  inventoryMode?: "NONE" | "SIMPLE" | "RECIPE_BASED" | null;
  description?: string;
  durationMinutes?: number;
  previousPrice?: number | null;
  badgeText?: string | null;
  badgeColor?: string | null;
  badges?: Array<{ text: string; color: string }> | null;
  images?: { id: string; url: string }[];
  recipes?: PublicRecipeLine[];
  optionGroups?: PublicOptionGroup[];
};

type CartLine = {
  itemId: string;
  quantity: number;
  excludedOptionalIngredientIds: string[];
  optionSelections: OptionSelection[];
};

type StoreFooterSettings = {
  description?: string | null;
  email?: string | null;
  phones?: unknown;
  socials?: unknown;
  showLogo?: boolean | null;
  showLocationButton?: boolean | null;
  locationLabel?: string | null;
  googleMapsUrl?: string | null;
  footerBackgroundColor?: string | null;
  footerTextColor?: string | null;
} | null;

const FOOTER_SOCIAL_TYPES = new Set([
  "facebook",
  "instagram",
  "youtube",
  "tiktok",
  "linkedin",
  "x",
  "twitter",
  "whatsapp",
  "website",
]);
const FOOTER_PLACEHOLDERS = new Set([
  "url o usuario",
  "https://goo.gl/maps/...",
  "email@negocio.com",
  "ingrese numero",
  "ingrese número",
]);

function hasRealFooterValue(value: string | null | undefined) {
  const clean = value?.trim();
  if (!clean) return false;
  return !FOOTER_PLACEHOLDERS.has(clean.toLowerCase());
}

function isUsableFooterUrl(value: string | null | undefined) {
  const clean = value?.trim();
  return Boolean(clean && hasRealFooterValue(clean) && /^https?:\/\/\S+\.\S+/i.test(clean));
}

function isFooterHexColor(value: string | null | undefined) {
  return /^#[0-9a-fA-F]{6}$/.test(value?.trim() ?? "");
}

function normalizeFooterPhones(value: unknown): FooterPhone[] {
  if (!Array.isArray(value)) return [];
  return value.reduce<FooterPhone[]>((acc, phone) => {
    if (!phone || typeof phone !== "object") return acc;
    const record = phone as Record<string, unknown>;
    const phoneValue = typeof record.value === "string" ? formatFooterPhone(record.value) : "";
    const label = typeof record.label === "string" ? record.label.trim() : "";
    if (!hasRealFooterValue(phoneValue)) return acc;
    acc.push({ label, value: phoneValue });
    return acc;
  }, []);
}

function normalizeFooterSocials(value: unknown): FooterSocial[] {
  if (!Array.isArray(value)) return [];
  return value.reduce<FooterSocial[]>((acc, social) => {
    if (!social || typeof social !== "object") return acc;
    const record = social as Record<string, unknown>;
    const type = typeof record.type === "string" ? record.type.trim().toLowerCase() : "";
    const label = typeof record.label === "string" ? record.label.trim() : "";
    const socialValue = typeof record.value === "string" ? record.value.trim() : "";
    if (type === "footer_logo") return acc;
    if (!FOOTER_SOCIAL_TYPES.has(type) || !hasRealFooterValue(socialValue)) return acc;
    if (type !== "whatsapp" && !isUsableFooterUrl(socialValue)) return acc;
    acc.push({ type, label, value: socialValue });
    return acc;
  }, []);
}

function canonicalizeOptionSelections(selections: OptionSelection[]) {
  return [...selections].sort((a, b) =>
    `${a.groupId}:${a.optionId}:${a.action}`.localeCompare(
      `${b.groupId}:${b.optionId}:${b.action}`,
    ),
  );
}

function optionSelectionKey(selections: OptionSelection[]) {
  return JSON.stringify(canonicalizeOptionSelections(selections));
}

function cartLineKey(line: CartLine) {
  return `${line.itemId}:${optionSelectionKey(line.optionSelections)}:${JSON.stringify(
    line.excludedOptionalIngredientIds,
  )}`;
}

function getDefaultSelectedOptionIds(item: Item) {
  return (item.optionGroups ?? []).flatMap((group) =>
    group.options
      .filter((option) => option.selectedByDefault)
      .map((option) => option.id),
  );
}

function resolveSelectedOptionIds(item: Item, selections: OptionSelection[]) {
  const selected = new Set(getDefaultSelectedOptionIds(item));
  const optionById = new Map(
    (item.optionGroups ?? []).flatMap((group) =>
      group.options.map((option) => [option.id, option] as const),
    ),
  );

  for (const selection of selections) {
    const option = optionById.get(selection.optionId);
    if (!option) continue;
    if (selection.action === "REMOVE") selected.delete(option.id);
    else selected.add(option.id);
  }

  return selected;
}

function buildOptionSelectionsFromSelectedIds(item: Item, selectedIds: Set<string>) {
  const selections: OptionSelection[] = [];
  for (const group of item.optionGroups ?? []) {
    for (const option of group.options) {
      const selected = selectedIds.has(option.id);
      if (selected && !option.selectedByDefault) {
        selections.push({ groupId: group.id, optionId: option.id, action: "ADD" });
      }
      if (!selected && option.selectedByDefault) {
        selections.push({ groupId: group.id, optionId: option.id, action: "REMOVE" });
      }
    }
  }
  return canonicalizeOptionSelections(selections);
}

function selectedOptionsForItem(item: Item, selections: OptionSelection[]) {
  const selectedIds = resolveSelectedOptionIds(item, selections);
  return (item.optionGroups ?? []).flatMap((group) =>
    group.options
      .filter((option) => selectedIds.has(option.id))
      .map((option) => ({ ...option, groupTitle: group.title })),
  );
}

function parsePublicItems(data: any): Item[] {
  const list = Array.isArray(data?.data) ? data.data : [];
  return list.map((item: any) => ({
    ...item,
    price: publicPrice(item.price, item.publishWithoutPrice),
    optionGroups: item.optionGroups?.map((group: PublicOptionGroup) => ({
      ...group, options: group.options.map((option) => ({
        ...option, priceDelta: publicPrice(option.priceDelta, item.publishWithoutPrice || item.price == null),
      })),
    })),
    previousPrice: item.publishWithoutPrice || item.price == null ? null :
      item.previousPrice != null
        ? Number(item.previousPrice)
        : item.compareAtPrice != null
          ? Number(item.compareAtPrice)
          : item.originalPrice != null
            ? Number(item.originalPrice)
            : null,
  }));
}

export default function PublicStoreClient({ initialData }: { initialData?: any } = {}) {
  const params = useParams();
  const slug = typeof params?.slug === "string" ? params.slug : "";
  const searchParams = useSearchParams();
  const preview = searchParams.get("preview") === "true";
  const router = useRouter();
  const canReturnToLogin =
    slug.trim().toLowerCase() === "sactec" &&
    searchParams.get("from") === "login";

  const catalogRef = useRef<Item[]>(parsePublicItems(initialData));
  const [knownItems, setKnownItems] = useState(() => new Map(parsePublicItems(initialData).map((item) => [item.id, item])));
  const catalogRequestRef = useRef(0);
  const [catalogChecking, setCatalogChecking] = useState(false);
  const [catalogError, setCatalogError] = useState(false);
  const [businessWhatsapp, setBusinessWhatsapp] = useState<string>(initialData?.business?.phoneWhatsapp ?? "");
  const businessContactRef = useRef({ name: initialData?.business?.name ?? "", phone: initialData?.business?.phoneWhatsapp ?? "" });
  const [items, setItems] = useState<Item[]>(() => parsePublicItems(initialData));
  const [businessName, setBusinessName] = useState<string>(initialData?.business?.name ?? "");
  const [businessSubtitle, setBusinessSubtitle] = useState("");
  const [businessLogoUrl, setBusinessLogoUrl] = useState<string | null>(initialData?.business?.logoUrl || null);
  const [footerSettings, setFooterSettings] = useState<StoreFooterSettings>(initialData?.business?.storeFooterSettings ?? null);
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(!initialData);

  const [cart, setCart] = useState<CartLine[]>([]);
  const [showCartModal, setShowCartModal] = useState(false);
  const [showAppointmentLookup, setShowAppointmentLookup] = useState(false);

  const [selectedService, setSelectedService] = useState<Item | null>(null);
  const [selectedProduct, setSelectedProduct] = useState<Item | null>(null);
  const [customizingProduct, setCustomizingProduct] = useState<Item | null>(null);
  const [draftExcludedOptionalIds, setDraftExcludedOptionalIds] = useState<string[]>([]);
  const [draftSelectedOptionIds, setDraftSelectedOptionIds] = useState<string[]>([]);
  const [editingCartKey, setEditingCartKey] = useState<string | null>(null);
  const [selectedDateKey, setSelectedDateKey] = useState<string | null>(null);

  const [customerName, setCustomerName] = useState("");
  const [countryCode, setCountryCode] = useState("57");
  const [phoneNumber, setPhoneNumber] = useState("");
  const [paymentMethod, setPaymentMethod] = useState<"CASH" | "BANK_TRANSFER">("CASH");
  const [buyerNit, setBuyerNit] = useState("");
  const [buyerEmail, setBuyerEmail] = useState("");
  const [buyerUiType, setBuyerUiType] = useState<"PERSON" | "COMPANY">("PERSON");
  const [buyerIsLegalEntity, setBuyerIsLegalEntity] = useState(false);
  const [buyerIsLargeTaxpayer, setBuyerIsLargeTaxpayer] = useState(false);
  const [buyerIsSelfWithholder, setBuyerIsSelfWithholder] = useState(false);
  const [buyerIsRegimenSimple, setBuyerIsRegimenSimple] = useState(false);
  const [fiscalMunicipalityCode, setFiscalMunicipalityCode] = useState("");
  const [reteIcaRateOverride, setReteIcaRateOverride] = useState<number | undefined>(undefined);
  const [hasFiscalConfiguration, setHasFiscalConfiguration] = useState(false);
  const [simpleRegimeSalesEnabled, setSimpleRegimeSalesEnabled] = useState(false);
  const [publicTaxPreview, setPublicTaxPreview] = useState<TaxPreviewResponse | null>(null);
  const [previewRequestKey, setPreviewRequestKey] = useState<string | null>(null);
  const [publicTaxPreviewStatus, setPublicTaxPreviewStatus] = useState<"idle" | "loading" | "ready" | "error">("idle");

  const [category, setCategory] = useState<string>("");
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const checkoutAttemptRef = useRef<{ fingerprint: string; key: string } | null>(null);
  const [isSubmittingOrder, setIsSubmittingOrder] = useState(false);
  const quotationAttemptRef = useRef<{ fingerprint: string; key: string } | null>(null);
  const [isRequestingQuotation, setIsRequestingQuotation] = useState(false);
  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const [isHeaderVisible, setIsHeaderVisible] = useState(true);
  const lastScrollYRef = useRef(0);
  const transitionContainerRef = useRef<HTMLDivElement | null>(null);
  const offsetRef = useRef(0);
  const fallbackTimerRef = useRef<number | null>(null);
  const transitionLockedRef = useRef(false);
  const pendingNavigationRef = useRef(false);
  const hasNavigatedRef = useRef(false);
  const [viewportWidth, setViewportWidth] = useState(0);
  const [navigationOffset, setNavigationOffset] = useState(0);
  const [isNavigationSettling, setIsNavigationSettling] = useState(false);
  const [navigationSettleDuration, setNavigationSettleDuration] = useState(320);
  const hasOpenOverlay = Boolean(
    showCartModal ||
      customizingProduct ||
      selectedProduct ||
      selectedService ||
      showAppointmentLookup,
  );

  const handleShareItem = useCallback(
    async (itemToShare: Item) => {
      const itemUrl = `${window.location.origin}/tienda/${slug}?producto=${itemToShare.id}`;
      const shareData = {
        title: itemToShare.name,
        text: `Mira ${itemToShare.name} en ${businessName || "nuestra tienda"}`,
        url: itemUrl,
      };

      try {
        if (navigator.share) {
          await navigator.share(shareData);
          return;
        }

        if (navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(itemUrl);
          toast.success("Link del producto copiado al portapapeles");
          return;
        }

        window.prompt("Copia el link del producto:", itemUrl);
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") {
          return;
        }
        toast.error("No se pudo compartir el producto");
      }
    },
    [slug, businessName],
  );

  useEffect(() => {
    const node = transitionContainerRef.current;
    if (!node) return;
    const updateWidth = () => setViewportWidth(node.clientWidth || window.innerWidth);
    updateWidth();
    const observer = new ResizeObserver(updateWidth);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  useEffect(
    () => () => {
      if (fallbackTimerRef.current !== null) window.clearTimeout(fallbackTimerRef.current);
    },
    [],
  );

  const setVisualNavigationOffset = useCallback((nextOffset: number) => {
    offsetRef.current = nextOffset;
    setNavigationOffset(nextOffset);
  }, []);

  const navigateToLoginOnce = useCallback(() => {
    if (hasNavigatedRef.current) return;
    hasNavigatedRef.current = true;
    router.push("/login");
  }, [router]);

  const startLoginTransition = useCallback(
    (velocity?: number) => {
      if (!canReturnToLogin || hasOpenOverlay || transitionLockedRef.current) return;
      transitionLockedRef.current = true;
      hasNavigatedRef.current = false;
      pendingNavigationRef.current = true;

      const width = transitionContainerRef.current?.clientWidth || viewportWidth || window.innerWidth;
      const prefersReducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      const duration = prefersReducedMotion
        ? 80
        : velocity === undefined
          ? 220
          : getNavigationSettleDuration(velocity);

      setIsNavigationSettling(true);
      setNavigationSettleDuration(duration);
      setVisualNavigationOffset(width);

      if (fallbackTimerRef.current !== null) window.clearTimeout(fallbackTimerRef.current);
      fallbackTimerRef.current = window.setTimeout(navigateToLoginOnce, duration + 80);
    },
    [
      canReturnToLogin,
      hasOpenOverlay,
      navigateToLoginOnce,
      setVisualNavigationOffset,
      viewportWidth,
    ],
  );

  const cancelLoginTransition = useCallback(() => {
    pendingNavigationRef.current = false;
    if (fallbackTimerRef.current !== null) {
      window.clearTimeout(fallbackTimerRef.current);
      fallbackTimerRef.current = null;
    }

    if (Math.abs(offsetRef.current) < 1) {
      transitionLockedRef.current = false;
      setIsNavigationSettling(false);
      return;
    }

    transitionLockedRef.current = true;
    setIsNavigationSettling(true);
    setNavigationSettleDuration(
      window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 80 : 320,
    );
    setVisualNavigationOffset(0);
  }, [setVisualNavigationOffset]);

  const {
    isDragging: isNavigationDragging,
    onPointerDown: onNavigationPointerDown,
    onPointerMove: onNavigationPointerMove,
    onPointerUp: onNavigationPointerUp,
    onPointerCancel: onNavigationPointerCancel,
  } = useInteractiveHorizontalNavigation({
    direction: "right",
    edgeStart: 80,
    disabled: !canReturnToLogin || hasOpenOverlay || isNavigationSettling,
    onOffsetChange: setVisualNavigationOffset,
    onComplete: startLoginTransition,
    onCancel: cancelLoginTransition,
  });

  useEffect(() => {
    const handleScroll = () => {
      const currentScrollY = window.scrollY;

      if (currentScrollY <= 10) {
        setIsHeaderVisible(true);
      } else if (currentScrollY > lastScrollYRef.current) {
        // Scrolling down
        if (currentScrollY > 60) {
          setIsHeaderVisible(false);
        }
      } else {
        // Scrolling up
        setIsHeaderVisible(true);
      }

      lastScrollYRef.current = currentScrollY;
    };

    window.addEventListener("scroll", handleScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", handleScroll);
    };
  }, []);

  const closeProductDetail = () => setSelectedProduct(null);

  useEffect(() => {
    try {
      const profile = readBusinessProfile();
      if (profile.subtitle?.trim()) setBusinessSubtitle(profile.subtitle.trim());
    } catch { }
  }, []);

  useEffect(() => {
    if (!selectedProduct) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, [selectedProduct]);

  useEffect(() => {
    if (!selectedProduct) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") closeProductDetail();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [selectedProduct]);

  // Always fetch the complete catalog; the PRODUCT/SERVICE selector is only a view.
  const refreshCatalog = useCallback(async () => {
    const request = ++catalogRequestRef.current;
    setCatalogChecking(true);
    setCatalogError(false);
    try {
      const res = await fetch(`${API_URL}/public/${encodeURIComponent(slug)}/items`, { cache: "no-store" });
      if (!res.ok) throw new Error("No se pudo verificar el catálogo");
      const data = await res.json();
      if (request !== catalogRequestRef.current) throw new Error("El catálogo se está actualizando");
      if (!Array.isArray(data?.data)) throw new Error("Catálogo inválido");
      if (data.business?.slug && data.business.slug !== slug) {
        router.replace(`/tienda/${encodeURIComponent(data.business.slug)}${window.location.search}`);
        throw new Error("Actualizando la dirección de la tienda");
      }
      const nextItems = parsePublicItems(data);
      const nextIds = new Set(nextItems.map((item) => item.id));
      // Retain names and selections for unavailable cart lines, but discard all their money.
      setKnownItems((previous) => {
        const next = new Map(previous);
        for (const [id, old] of next) {
          if (!nextIds.has(id)) next.set(id, {
            ...old, price: null, previousPrice: null,
            optionGroups: old.optionGroups?.map((group) => ({ ...group,
              options: group.options.map((option) => ({ ...option, priceDelta: null })),
            })),
          });
        }
        for (const item of nextItems) next.set(item.id, item);
        return JSON.stringify([...previous]) === JSON.stringify([...next]) ? previous : next;
      });
      const changed = JSON.stringify(catalogRef.current) !== JSON.stringify(nextItems);
      catalogRef.current = nextItems;
      if (changed) {
        setPublicTaxPreview(null);
        setPublicTaxPreviewStatus("idle");
        setItems(nextItems);
      }
      const current = (old: Item | null) => old ? nextItems.find((item) => item.id === old.id) ?? null : null;
      setSelectedProduct(current);
      setSelectedService(old => { const item = current(old); return item && requiresItemAppointment(item) ? item : null; });
      setCustomizingProduct(current);
      setBusinessName(data.business?.name ?? "");
      setBusinessWhatsapp(data.business?.phoneWhatsapp ?? "");
      businessContactRef.current = { name: data.business?.name ?? "", phone: data.business?.phoneWhatsapp ?? "" };
      setBusinessLogoUrl(data.business?.logoUrl || null);
      setFooterSettings(data.business?.storeFooterSettings ?? null);
      return { items: nextItems, changed };
    } catch (error) {
      if (request === catalogRequestRef.current) setCatalogError(true);
      throw error;
    } finally {
      if (request === catalogRequestRef.current) {
        setCatalogChecking(false);
        setLoading(false);
      }
    }
  }, [slug, router]);

  useEffect(() => {
    if (!slug) return;
    const refresh = () => { void refreshCatalog().catch(() => {}); };
    const requestState = catalogRequestRef;
    const initialRefresh = window.setTimeout(refresh, 0);
    window.addEventListener("focus", refresh);
    const onVisible = () => { if (document.visibilityState === "visible") refresh(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      ++requestState.current;
      window.clearTimeout(initialRefresh);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [slug, refreshCatalog]);

  useEffect(() => {
    if (!showCartModal) return;
    const refresh = () => { void refreshCatalog().catch(() => {}); };
    refresh();
    const timer = window.setInterval(refresh, 30000);
    return () => window.clearInterval(timer);
  }, [showCartModal, refreshCatalog]);

  const openedDeepLink = useRef<string | null>(null);
  useEffect(() => {
    const targetId = searchParams.get("producto") || searchParams.get("item");
    if (!targetId || openedDeepLink.current === targetId) return;
    const item = items.find((entry) => entry.id === targetId);
    if (!item) return;
    const timer = window.setTimeout(() => {
      openedDeepLink.current = targetId;
      if (requiresItemAppointment(item)) setSelectedService(item);
      else setSelectedProduct(item);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [items, searchParams]);

  const footerConfig = useMemo<FooterConfig>(() => {
    const description =
      typeof footerSettings?.description === "string"
        ? footerSettings.description.trim()
        : "";
    const email =
      typeof footerSettings?.email === "string"
        ? footerSettings.email.trim()
        : "";
    const googleMapsUrl =
      typeof footerSettings?.googleMapsUrl === "string"
        ? footerSettings.googleMapsUrl.trim()
        : "";
    const showLocation = Boolean(
      footerSettings?.showLocationButton && isUsableFooterUrl(googleMapsUrl),
    );

    return {
      backgroundColor: isFooterHexColor(footerSettings?.footerBackgroundColor)
        ? footerSettings?.footerBackgroundColor?.trim().toLowerCase()
        : undefined,
      textColor: isFooterHexColor(footerSettings?.footerTextColor)
        ? footerSettings?.footerTextColor?.trim().toLowerCase()
        : undefined,
      titulo: businessName,
      frasePrincipal: description || undefined,
      logoUrl: businessLogoUrl,
      showLogo: Boolean(footerSettings?.showLogo),
      contacto: {
        email: hasRealFooterValue(email) ? email : undefined,
        telefonos: normalizeFooterPhones(footerSettings?.phones),
        redesSociales: normalizeFooterSocials(footerSettings?.socials),
        ubicacion: showLocation
          ? {
            label:
              typeof footerSettings?.locationLabel === "string" &&
                hasRealFooterValue(footerSettings.locationLabel)
                ? footerSettings.locationLabel.trim()
                : "Como llegar",
            value: googleMapsUrl,
          }
          : undefined,
      },
    };
  }, [businessLogoUrl, businessName, footerSettings]);
  const headerGoogleMapsUrl =
    typeof footerSettings?.googleMapsUrl === "string"
      ? footerSettings.googleMapsUrl.trim()
      : "";
  const headerLocationUrl =
    footerSettings?.showLocationButton && isUsableFooterUrl(headerGoogleMapsUrl)
      ? headerGoogleMapsUrl
      : "";
  const headerLocationLabel =
    typeof footerSettings?.locationLabel === "string" && hasRealFooterValue(footerSettings.locationLabel)
      ? footerSettings.locationLabel.trim()
      : "Cómo llegar";

  const headerSubtitle =
    typeof footerSettings?.description === "string" && hasRealFooterValue(footerSettings.description)
      ? footerSettings.description.trim()
      : businessSubtitle.trim();

  const resetReservationUi = () => {
    setSelectedService(null);
    setSelectedDateKey(null);
  };

  const handleReserve = async (data: any) => {
    if (preview) {
      toast("Modo administrador: las reservas estan deshabilitadas");
      return;
    }
    // El fetch lo maneja ReservationDrawer internamente
  };

  const getRequiredRecipeLines = (item: Item | null) => {
    return (item?.recipes ?? []).filter((line) => !line.isOptional);
  };

  const getOptionalRecipeLines = (item: Item | null) => {
    return (item?.recipes ?? []).filter((line) => line.isOptional);
  };

  const addToCart = (
    id: string,
    excludedOptionalIngredientIds: string[] = [],
    optionSelections: OptionSelection[] = [],
  ) => {
    if (preview) {
      toast("Modo administrador: las compras estan deshabilitadas");
      return;
    }

    const uniqueExcludedIds = Array.from(new Set(excludedOptionalIngredientIds));
    const canonicalSelections = canonicalizeOptionSelections(optionSelections);
    const canonicalKey = optionSelectionKey(canonicalSelections);
    setCart((prev) => {
      const existing = prev.find(
        (line) =>
          line.itemId === id &&
          optionSelectionKey(line.optionSelections) === canonicalKey &&
          JSON.stringify(line.excludedOptionalIngredientIds) === JSON.stringify(uniqueExcludedIds),
      );
      if (existing) {
        return prev.map((line) =>
          line === existing
            ? {
              ...line,
              quantity: line.quantity + 1,
              excludedOptionalIngredientIds: uniqueExcludedIds,
              optionSelections: canonicalSelections,
            }
            : line,
        );
      }
      return [
        ...prev,
        {
          itemId: id,
          quantity: 1,
          excludedOptionalIngredientIds: uniqueExcludedIds,
          optionSelections: canonicalSelections,
        },
      ];
    });
    toast.success("Producto agregado");
  };

  const increaseQty = (key: string) => {
    setCart((prev) =>
      prev.map((line) =>
        cartLineKey(line) === key ? { ...line, quantity: line.quantity + 1 } : line,
      ),
    );
  };

  const decreaseQty = (key: string) => {
    setCart((prev) =>
      prev
        .map((line) =>
          cartLineKey(line) === key ? { ...line, quantity: line.quantity - 1 } : line,
        )
        .filter((line) => line.quantity > 0),
    );
  };

  const removeItem = (key: string) => {
    setCart((prev) => prev.filter((line) => cartLineKey(line) !== key));
  };

  const openCustomizationOrAdd = (item: Item) => {
    if (item.type === "PRODUCT" && (item.optionGroups?.length ?? 0) > 0) {
      setDraftSelectedOptionIds(getDefaultSelectedOptionIds(item));
      setDraftExcludedOptionalIds([]);
      setCustomizingProduct(item);
      return;
    }

    const optionalLines = getOptionalRecipeLines(item);
    if (item.type === "PRODUCT" && optionalLines.length > 0) {
      setDraftExcludedOptionalIds([]);
      setDraftSelectedOptionIds([]);
      setCustomizingProduct(item);
      return;
    }
    addToCart(item.id);
  };

  const confirmCustomizedProduct = () => {
    if (!customizingProduct) return;
    const optionSelections =
      (customizingProduct.optionGroups?.length ?? 0) > 0
        ? buildOptionSelectionsFromSelectedIds(
          customizingProduct,
          new Set(draftSelectedOptionIds),
        )
        : [];
    if (editingCartKey) {
      const previous = cart.find((line) => cartLineKey(line) === editingCartKey);
      setCart((current) => {
        const withoutEdited = current.filter(
          (line) => cartLineKey(line) !== editingCartKey,
        );
        const replacement: CartLine = {
          itemId: customizingProduct.id,
          quantity: previous?.quantity ?? 1,
          excludedOptionalIngredientIds: Array.from(
            new Set(draftExcludedOptionalIds),
          ),
          optionSelections: canonicalizeOptionSelections(optionSelections),
        };
        const replacementKey = cartLineKey(replacement);
        const duplicate = withoutEdited.find(
          (line) => cartLineKey(line) === replacementKey,
        );
        if (!duplicate) return [...withoutEdited, replacement];
        return withoutEdited.map((line) =>
          line === duplicate
            ? { ...line, quantity: line.quantity + replacement.quantity }
            : line,
        );
      });
    } else {
      addToCart(customizingProduct.id, draftExcludedOptionalIds, optionSelections);
    }
    setCustomizingProduct(null);
    setEditingCartKey(null);
    setDraftExcludedOptionalIds([]);
    setDraftSelectedOptionIds([]);
  };

  const cartItems = useMemo(() => {
    return cart
      .map((line) => {
        const current = items.find((i) => i.id === line.itemId);
        const item = current ?? knownItems.get(line.itemId);
        if (!item) return null;
        const excludedNames = line.excludedOptionalIngredientIds
          .map(
            (ingredientId) =>
              item.recipes?.find((recipe) => recipe.ingredientId === ingredientId)
                ?.ingredient?.name,
          )
          .filter(Boolean) as string[];
        const selectedOptions = selectedOptionsForItem(item, line.optionSelections);
        const invalidSelection = line.optionSelections.some((selection) =>
          !(item.optionGroups ?? []).some((group) => group.id === selection.groupId &&
            group.options.some((option) => option.id === selection.optionId &&
              (selection.action === "REMOVE" || option.hasStock !== false))),
        );
        return {
          ...item,
          cartKey: cartLineKey(line),
          quantity: line.quantity,
          unavailable: !current || invalidSelection || requiresItemAppointment(item),
          price: publicLinePrice(item.price, selectedOptions.map((option) => option.priceDelta)),
          basePrice: item.price,
          optionSelections: line.optionSelections,
          selectedOptionNames: selectedOptions.map((option) => option.name),
          selectedOptionSummary: selectedOptions.map((option) => ({
            groupTitle: option.groupTitle,
            optionName: option.name,
            priceDelta: option.priceDelta,
          })),
          excludedOptionalIngredientIds: line.excludedOptionalIngredientIds,
          excludedOptionalIngredientNames: excludedNames,
        };
      })
      .filter(Boolean) as (Item & {
        quantity: number;
        cartKey: string;
        basePrice: number | null;
        unavailable: boolean;
        optionSelections: OptionSelection[];
        selectedOptionNames: string[];
        selectedOptionSummary: Array<{
          groupTitle: string;
          optionName: string;
          priceDelta: number | null;
        }>;
        excludedOptionalIngredientIds: string[];
        excludedOptionalIngredientNames: string[];
      })[];
  }, [cart, items, knownItems]);

  const hasHiddenPrices = cartItems.some((item) => item.price == null);
  const hasUnavailableItems = cartItems.some((item) => item.unavailable);
  const consultationAvailable = consultationUrl(businessWhatsapp, businessName, cartItems) !== null;
  const handleConsult = async () => {
    if (preview || isSubmittingOrder || !cartItems.length) return;
    // Open synchronously to avoid popup blockers, navigate only after fresh validation.
    const popup = window.open("about:blank", "_blank");
    if (popup) popup.opener = null;
    setIsSubmittingOrder(true);
    try {
      const fresh = await refreshCatalog();
      if (fresh.changed || hasUnavailableItems) {
        popup?.close();
        toast("El catálogo cambió. Revisa tu selección antes de consultar.");
        return;
      }
      const contact = businessContactRef.current;
      const url = consultationUrl(contact.phone, contact.name, cartItems);
      if (!url) throw new Error("El negocio no tiene un número de WhatsApp válido");
      if (popup) popup.location.replace(url);
      else window.location.assign(url);
    } catch (error) {
      popup?.close();
      toast.error(error instanceof Error ? error.message : "No se pudo preparar la consulta");
    } finally { setIsSubmittingOrder(false); }
  };

  const cartCount = useMemo(
    () => cart.reduce((acc, line) => acc + line.quantity, 0),
    [cart]
  );

  const handleBuyerUiTypeChange = (nextType: "PERSON" | "COMPANY") => {
    if (nextType === "PERSON") {
      setBuyerIsLegalEntity(false);
      setBuyerIsLargeTaxpayer(false);
      setBuyerIsSelfWithholder(false);
      setBuyerIsRegimenSimple(false);
    }
    setBuyerUiType(nextType);
  };

  const buyerFiscalContext = useMemo<BuyerFiscalContext>(() => {
    const isCompany = buyerUiType === "COMPANY";
    return {
      buyerType: isCompany && buyerIsLegalEntity ? "JURIDICA" : "NATURAL",
        buyerName: isCompany || buyerNit.trim() ? customerName.trim() || null : null,
      buyerDocumentType: isCompany ? "NIT" : "CC",
      buyerDocumentNumber: buyerNit.trim() || null,
      buyerEmail: buyerEmail.trim() || null,
      buyerIsIvaResponsable: false,
      buyerIsRetenedor: false,
      buyerIsGranContribuyente: isCompany && buyerIsLargeTaxpayer,
      buyerIsAutorretenedor: isCompany && buyerIsSelfWithholder,
      buyerIsRegimenSimple:
        isCompany && simpleRegimeSalesEnabled && buyerIsRegimenSimple,
      buyerRequiresElectronicInvoice: false,
      fiscalMunicipalityCode: fiscalMunicipalityCode || null,
      reteIcaRateOverride,
      saleConcept: "GOODS",
    };
  }, [
    buyerEmail,
    buyerIsLargeTaxpayer,
    buyerIsLegalEntity,
    buyerIsRegimenSimple,
    buyerIsSelfWithholder,
    buyerNit,
    buyerUiType,
    customerName,
    fiscalMunicipalityCode,
    reteIcaRateOverride,
    simpleRegimeSalesEnabled,
  ]);

  useEffect(() => {
    let cancelled = false;
    fetch(`${API_URL}/public/${slug}/fiscal-settings`)
      .then((res) => (res.ok ? res.json() : null))
      .then((settings) => {
        if (!cancelled) {
          setHasFiscalConfiguration(settings?.fiscalContextEnabled === true);
          const regimenSimpleEnabled = settings?.simpleRegimeSalesEnabled === true;
          setSimpleRegimeSalesEnabled(regimenSimpleEnabled);
          if (!regimenSimpleEnabled) setBuyerIsRegimenSimple(false);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setHasFiscalConfiguration(false);
          setSimpleRegimeSalesEnabled(false);
          setBuyerIsRegimenSimple(false);
        }
      });
    return () => { cancelled = true; };
  }, [slug]);

  const taxRequestKey = JSON.stringify({ slug, buyerFiscalContext, cartItems });
  const currentTaxPreview = previewRequestKey === taxRequestKey ? publicTaxPreview : null;
  const currentTaxPreviewStatus = previewRequestKey === taxRequestKey ? publicTaxPreviewStatus : "loading";

  useEffect(() => {
    if (!hasFiscalConfiguration || cartItems.length === 0 || hasHiddenPrices || hasUnavailableItems || catalogError) {
      setPublicTaxPreview(null);
      setPublicTaxPreviewStatus("idle");
      return;
    }
    // Never display a fiscal total calculated for a previous cart or buyer.
    setPublicTaxPreview(null);
    setPublicTaxPreviewStatus("loading");
    setPreviewRequestKey(taxRequestKey);
    let cancelled = false;
    const controller = new AbortController();
    const catalogSnapshot = JSON.stringify(catalogRef.current);
    const timer = window.setTimeout(async () => {
      try {
        const res = await fetch(`${API_URL}/public/${slug}/tax-preview`, {
          cache: "no-store",
          signal: controller.signal,
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            ...buyerFiscalContext,
            cartItems: cartItems.map((item) => ({
              itemId: item.id,
              quantity: item.quantity,
              unitPrice: item.price,
            })),
          }),
        });
        if (!res.ok) throw new Error("Public tax preview failed");
        const preview = normalizePublicTaxPreview(await res.json());
        if (!preview) throw new Error("Invalid public tax preview response");
        if (!cancelled && catalogSnapshot === JSON.stringify(catalogRef.current)) {
          setPublicTaxPreview(preview);
          setPublicTaxPreviewStatus("ready");
        }
      } catch {
        if (!cancelled && catalogSnapshot === JSON.stringify(catalogRef.current)) setPublicTaxPreviewStatus("error");
      }
    }, 350);
    return () => {
      cancelled = true;
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [buyerFiscalContext, cartItems, hasFiscalConfiguration, slug, hasHiddenPrices, hasUnavailableItems, catalogError, taxRequestKey]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const visibleItems = category ? items.filter((item) => item.type === category) : items;
    if (!q) return visibleItems;

    return visibleItems.filter((i) => {
      const name = i.name?.toLowerCase() ?? "";
      const desc = i.description?.toLowerCase() ?? "";
      const typeLabel = i.type === "SERVICE" ? "servicio" : "producto";

      return (
        name.includes(q) ||
        desc.includes(q) ||
        typeLabel.includes(q)
      );
    });
  }, [items, query, category]);

  useEffect(() => {
    if (!isSearchOpen) return;
    const id = window.setTimeout(() => searchInputRef.current?.focus(), 0);
    return () => window.clearTimeout(id);
  }, [isSearchOpen]);

  const handleConfirmOrder = async (documentVal?: string) => {
    if (preview) {
      toast("Modo administrador: no se pueden realizar pedidos");
      return;
    }
    if (isSubmittingOrder || hasHiddenPrices || hasUnavailableItems || !cartItems.length) return;
    if (hasFiscalConfiguration && currentTaxPreviewStatus !== "ready") return;

    try {
      setIsSubmittingOrder(true);
      const fresh = await refreshCatalog();
      if (fresh.changed) {
        toast("El catálogo cambió. Revisa los precios y tu selección antes de confirmar.");
        return;
      }
      const note = documentVal?.trim() ? `CEDULA: ${documentVal.trim()}` : null;
      const checkoutPayload = {
        customerName,
        customerWhatsapp: `${countryCode}${phoneNumber}`,
        paymentMethod,
        items: cartItems.map((item) => ({
          itemId: item.id,
          quantity: item.quantity,
          excludedOptionalIngredientIds: [...item.excludedOptionalIngredientIds].sort(),
          optionSelections: [...item.optionSelections].sort((a, b) =>
            `${a.groupId}:${a.optionId}:${a.action}`.localeCompare(
              `${b.groupId}:${b.optionId}:${b.action}`,
            ),
          ),
        })),
        note,
        ...(hasFiscalConfiguration ? { buyerFiscalContext } : {}),
      };
      const fingerprint = JSON.stringify(checkoutPayload);
      if (checkoutAttemptRef.current?.fingerprint !== fingerprint) {
        checkoutAttemptRef.current = {
          fingerprint,
          key: generateCreationId(),
        };
      }

      const res = await fetch(`${API_URL}/public/${slug}/order`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          ...checkoutPayload,
          idempotencyKey: checkoutAttemptRef.current.key,
        }),
      });

      if (!res.ok) {
        await refreshCatalog().catch(() => {});
        const message = await readApiError(res);
        toast.error(message);
        return;
      }

      toast.success("Compra enviada");

      checkoutAttemptRef.current = null;
      setCart([]);
      setShowCartModal(false);
      setCustomerName("");
      setPhoneNumber("");
      setPaymentMethod("CASH");
      setBuyerNit("");
      setBuyerEmail("");
      setBuyerUiType("PERSON");
      setBuyerIsLegalEntity(false);
      setBuyerIsLargeTaxpayer(false);
      setBuyerIsSelfWithholder(false);
      setBuyerIsRegimenSimple(false);
      setFiscalMunicipalityCode("");
      setReteIcaRateOverride(undefined);
      setPublicTaxPreview(null);
      setPublicTaxPreviewStatus("idle");
    } catch (error) {
      console.error("Order error:", error);
      toast.error("Error al enviar pedido");
    } finally {
      setIsSubmittingOrder(false);
    }
  };

  // Solo líneas y datos de contacto: el backend pone precios, nombres y vigencia.
  const handleRequestQuotation = async (documentVal?: string) => {
    if (preview) {
      toast("Modo administrador: no se pueden solicitar cotizaciones");
      return;
    }
    if (isRequestingQuotation) return;

    try {
      setIsRequestingQuotation(true);
      const payload = {
        customerName,
        customerWhatsapp: `${countryCode}${phoneNumber}`,
        customerDocument: documentVal?.trim() || undefined,
        items: cartItems.map((item) => ({ itemId: item.id, quantity: item.quantity })),
      };
      const fingerprint = JSON.stringify(payload);
      if (quotationAttemptRef.current?.fingerprint !== fingerprint) {
        quotationAttemptRef.current = { fingerprint, key: generateCreationId() };
      }

      const res = await fetch(`${API_URL}/public/${slug}/quotation`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...payload, idempotencyKey: quotationAttemptRef.current.key }),
      });
      if (!res.ok) {
        toast.error(await readApiError(res));
        return;
      }

      const { number } = (await res.json()) as { number?: string };
      toast.success(number ? `Cotización ${number} solicitada` : "Cotización solicitada");
      quotationAttemptRef.current = null;
      setCart([]);
      setShowCartModal(false);
    } catch (error) {
      console.error("Quotation error:", error);
      toast.error("Error al solicitar la cotización");
    } finally {
      setIsRequestingQuotation(false);
    }
  };

  return (
    <div
      ref={transitionContainerRef}
      onPointerDown={onNavigationPointerDown}
      onPointerMove={onNavigationPointerMove}
      onPointerUp={onNavigationPointerUp}
      onPointerCancel={onNavigationPointerCancel}
      className="relative min-h-dvh overflow-x-clip touch-pan-y"
    >
      {canReturnToLogin && <NavigationTransitionBackdrop destination="login" />}
      <div
        className={`relative z-10 flex min-h-screen flex-col bg-white ${isNavigationDragging ? "cursor-grabbing select-none" : ""
          }`}
        style={
          canReturnToLogin &&
            (navigationOffset !== 0 || isNavigationDragging || isNavigationSettling)
            ? {
              transform: `translate3d(${navigationOffset}px, 0, 0)`,
              transition: isNavigationDragging
                ? "none"
                : `transform ${navigationSettleDuration}ms cubic-bezier(0.22, 1, 0.36, 1)`,
              willChange: "transform",
              backfaceVisibility: "hidden",
            }
            : undefined
        }
        onTransitionEnd={(event) => {
          if (event.target !== event.currentTarget || event.propertyName !== "transform") return;
          if (pendingNavigationRef.current) {
            navigateToLoginOnce();
            return;
          }
          transitionLockedRef.current = false;
          setIsNavigationSettling(false);
        }}
      >
        <header
          className="sticky top-0 z-40 bg-white/90 backdrop-blur transition-transform duration-300 ease-in-out"
          style={{
            paddingTop: "env(safe-area-inset-top, 0px)",
            transform: isHeaderVisible ? "translateY(0)" : "translateY(-100%)",
          }}
        >
          <div className="mx-auto flex min-h-[72px] py-3 w-full max-w-[420px] lg:max-w-6xl items-center justify-between gap-2 px-4 lg:px-6">
            <div className="flex min-w-0 flex-1 items-center gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-full bg-transparent text-slate-700 shadow-none ring-0 relative">
                {businessLogoUrl ? (
                  <Image
                    src={businessLogoUrl}
                    alt={`Logo de ${businessName || "Tienda"}`}
                    width={40}
                    height={40}
                    className="h-full w-full object-contain rounded-full"
                  />
                ) : (
                  <Store className="h-5 w-5" />
                )}
              </div>
              <div className="min-w-0 flex-1 leading-tight text-left">
                <h1 className="truncate text-[20px] font-semibold text-neutral-900">
                  {businessName || "Tienda"}
                </h1>
                {headerSubtitle && (
                  <div className="truncate text-[13px] font-medium text-slate-500">
                    {headerSubtitle}
                  </div>
                )}
                <div
                  className="truncate text-[13px] font-semibold text-[#0B3F64]"
                  style={headerSubtitle ? { display: "none" } : undefined}
                >
                  Catálogo
                </div>
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-2">
              <button
                type="button"
                onClick={() => setShowAppointmentLookup(true)}
                className="inline-flex h-10 items-center justify-center gap-1.5 rounded-full bg-slate-50 border border-slate-200 text-[#0B3F64] px-3 shadow-sm transition hover:bg-slate-100 active:scale-95 text-xs font-semibold"
                aria-label="Mis turnos"
                title="Consultar mis turnos"
              >
                <CalendarDays className="h-4 w-4 text-[#0B3F64]" />
                <span className="hidden sm:inline">Mis Turnos</span>
              </button>

              {headerLocationUrl && (
                <a
                  href={headerLocationUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex h-10 w-10 items-center justify-center rounded-full bg-slate-50 border border-slate-200 text-slate-700 shadow-sm transition hover:bg-slate-100 active:scale-95"
                  aria-label={headerLocationLabel}
                  title="Cómo llegar"
                >
                  <MapPin className="h-4 w-4 text-[#0B3F64]" />
                </a>
              )}
              <button
                type="button"
                onClick={() => setShowCartModal(true)}
                className="relative flex h-10 w-10 items-center justify-center rounded-full bg-transparent text-[#0B3F64] hover:text-[#0B3F64]/80 shadow-none ring-0 transition hover:bg-[#0B3F64]/5 active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0B3F64]/30"
                aria-label="Carrito"
              >
                <ShoppingBag className="h-5 w-5" />
                {cartCount > 0 && (
                  <span className="absolute -right-1 -top-1 flex h-5 min-w-5 items-center justify-center rounded-full bg-[#E6EFF5] px-1 text-[11px] font-semibold text-[#0B3F64] shadow-sm">
                    {cartCount}
                  </span>
                )}
              </button>
            </div>
          </div>

          <div className="mx-auto w-full max-w-[420px] lg:max-w-6xl px-4 lg:px-6 pb-3 space-y-3">
            <div className="flex h-10 items-center gap-3 rounded-full bg-slate-100 px-4 shadow-none ring-1 ring-black/5">
              <Search className="h-4 w-4 text-slate-400" />
              <input
                ref={searchInputRef}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Buscar..."
                className="h-9 w-full bg-transparent text-sm outline-none text-[#0f172a] placeholder:text-slate-400"
              />
            </div>

            <div className="flex flex-nowrap min-w-0 flex-1 items-center gap-2 overflow-x-auto [scrollbar-width:none] [-ms-overflow-style:none] [&::-webkit-scrollbar]:hidden">
              {([
                { key: "", label: "Todo" },
                { key: "PRODUCT", label: "Productos" },
                { key: "SERVICE", label: "Servicios" },
              ] as const).map((opt) => {
                const active = category === opt.key;
                return (
                  <button
                    key={opt.key}
                    onClick={() => setCategory(opt.key)}
                    className={cn(
                      "shrink-0 px-4 py-1.5 rounded-full text-[13px] font-medium transition flex items-center gap-1.5",
                      active
                        ? "bg-[#E6EFF5] text-[#0B3F64] font-semibold"
                        : "bg-slate-100 text-slate-600 hover:bg-slate-200/80"
                    )}
                    type="button"
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>
        </header>

        {preview && (
          <div className="bg-amber-100 text-amber-800 text-sm text-center py-2 font-medium">
            Modo administrador - vista previa de la tienda
          </div>
        )}

        <main className="flex-grow mx-auto w-full max-w-[420px] lg:max-w-6xl px-4 lg:px-6 pb-28 pt-0">
          {loading ? (
            <p className="text-center mt-6 text-neutral-400">Cargando...</p>
          ) : (
            <div className="grid grid-cols-2 gap-x-3 gap-y-6 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 lg:gap-x-4 lg:gap-y-6 justify-items-center">
              {filtered.map((item) => (
                <ProductCard
                  key={item.id}
                  item={item}
                  preview={preview}
                  onOpen={() =>
                    requiresItemAppointment(item)
                      ? setSelectedProduct(item)
                      : (item.optionGroups?.length ?? 0) > 0
                        ? openCustomizationOrAdd(item)
                        : setSelectedProduct(item)
                  }
                  onPlus={() =>
                    requiresItemAppointment(item) ? setSelectedService(item) : openCustomizationOrAdd(item)
                  }
                />
              ))}
            </div>
          )}
        </main>

        {/* Cart entry now lives in the header */}

        {showCartModal && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
            <div
              className="absolute inset-0 bg-black/40"
              onClick={() => setShowCartModal(false)}
            />

            <div className="relative z-10 w-full max-w-md">
              <CartSummary
                items={cartItems}
                onConsult={handleConsult}
                consultationAvailable={consultationAvailable}
                isCatalogChecking={catalogChecking}
                catalogError={catalogError}
                submitting={isSubmittingOrder}
                onIncreaseQty={increaseQty}
                onDecreaseQty={decreaseQty}
                onRemove={removeItem}
                onEdit={(key) => {
                  const line = cart.find((entry) => cartLineKey(entry) === key);
                  const item = line && items.find((entry) => entry.id === line.itemId);
                  if (!line || !item) return;
                  setEditingCartKey(key);
                  setDraftExcludedOptionalIds(line.excludedOptionalIngredientIds);
                  setDraftSelectedOptionIds(
                    Array.from(resolveSelectedOptionIds(item, line.optionSelections)),
                  );
                  setCustomizingProduct(item);
                  setShowCartModal(false);
                }}
                customerName={customerName}
                documentNumber={buyerNit}
                countryCode={countryCode}
                phoneNumber={phoneNumber}
                paymentMethod={paymentMethod}
                onPaymentMethodChange={setPaymentMethod}
                onConfirm={(doc) => handleConfirmOrder(doc)}
                onRequestQuotation={handleRequestQuotation}
                isRequestingQuotation={isRequestingQuotation}
                onClose={() => { if (!isSubmittingOrder) setShowCartModal(false); }}
                payableTotal={
                  hasFiscalConfiguration && currentTaxPreviewStatus === "ready"
                    ? currentTaxPreview?.netReceived
                    : undefined
                }
                isFiscalTotalPending={
                  hasFiscalConfiguration && cartItems.length > 0 && currentTaxPreviewStatus === "loading"
                }
                hasFiscalTotalError={
                  hasFiscalConfiguration && cartItems.length > 0 && currentTaxPreviewStatus === "error"
                }
                taxPreviewContent={hasFiscalConfiguration && !hasHiddenPrices && !hasUnavailableItems && !catalogChecking && !catalogError ? (
                  <section className="rounded-xl border border-slate-200 bg-white px-4 py-3" aria-live="polite">
                    <div className="mb-2 flex items-center justify-between">
                      <span className="text-xs font-semibold text-slate-700">Resumen del pedido</span>
                      {currentTaxPreviewStatus === "loading" && (
                        <span className="text-[11px] text-slate-500">Calculando…</span>
                      )}
                    </div>
                    {currentTaxPreview ? (
                      <div className="space-y-1 text-xs text-neutral-600">
                        <div className="flex justify-between"><span>Subtotal</span><span>{formatCop(currentTaxPreview.subtotal)}</span></div>
                        {currentTaxPreview.vatTotal > 0 && <div className="flex justify-between"><span>IVA</span><span>{formatCop(currentTaxPreview.vatTotal)}</span></div>}
                        {currentTaxPreview.impoconsumoTotal > 0 && <div className="flex justify-between"><span>Impoconsumo</span><span>{formatCop(currentTaxPreview.impoconsumoTotal)}</span></div>}
                        {currentTaxPreview.reteFuenteTotal > 0 && <div className="flex justify-between"><span>ReteFuente</span><span>-{formatCop(currentTaxPreview.reteFuenteTotal)}</span></div>}
                        {currentTaxPreview.reteIvaTotal > 0 && <div className="flex justify-between"><span>ReteIVA</span><span>-{formatCop(currentTaxPreview.reteIvaTotal)}</span></div>}
                        {currentTaxPreview.reteIcaTotal > 0 && <div className="flex justify-between"><span>ReteICA</span><span>-{formatCop(currentTaxPreview.reteIcaTotal)}</span></div>}
                      </div>
                    ) : currentTaxPreviewStatus === "error" ? (
                      <p className="text-xs text-amber-700">No se pudo actualizar el resumen fiscal.</p>
                    ) : (
                      <p className="text-xs text-slate-500">Calculando impuestos…</p>
                    )}
                  </section>
                ) : undefined}
                fiscalContent={(
                  <section className="space-y-3 rounded-2xl border border-sky-200 bg-sky-50/60 p-4">
                    <div className="flex items-center gap-2 text-[10px] font-semibold uppercase tracking-wide text-[#0B3F64]">
                      <FileText className="h-4 w-4 text-[#0B3F64]" aria-hidden="true" />
                      <span>Datos del comprador</span>
                      <span className="font-normal normal-case tracking-normal text-neutral-500">
                        Opcional
                      </span>
                    </div>

                    <label htmlFor="public-order-customer-name" className="sr-only">Nombre completo</label>
                    <input
                      id="public-order-customer-name"
                      type="text"
                      placeholder="Nombre completo"
                      value={customerName}
                      onChange={(event) => setCustomerName(event.target.value)}
                      className="h-11 w-full rounded-xl border border-sky-200 bg-white px-3 text-sm font-semibold text-neutral-800 outline-none transition placeholder:text-neutral-400 focus:border-[#0B3F64] focus:ring-2 focus:ring-[#0B3F64]/10"
                    />

                    <PhoneSelector
                      countryCode={countryCode}
                      onCountryCodeChange={setCountryCode}
                      phoneNumber={phoneNumber}
                      onPhoneNumberChange={setPhoneNumber}
                    />

                      <div className="grid h-10 grid-cols-2 rounded-xl bg-slate-100 p-1">
                        <button
                          type="button"
                          aria-pressed={buyerUiType === "PERSON"}
                          onClick={() => handleBuyerUiTypeChange("PERSON")}
                          className={`flex h-8 items-center justify-center gap-2 rounded-lg border text-xs font-bold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0B3F64] ${buyerUiType === "PERSON" ? "border-white bg-white text-slate-900 shadow-sm" : "border-transparent text-slate-500 hover:text-slate-700"}`}
                        >
                          <User className="h-3.5 w-3.5" aria-hidden="true" />
                          Persona
                        </button>
                        <button
                          type="button"
                          aria-pressed={buyerUiType === "COMPANY"}
                          onClick={() => handleBuyerUiTypeChange("COMPANY")}
                          className={`flex h-8 items-center justify-center gap-2 rounded-lg border text-xs font-bold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0B3F64] ${buyerUiType === "COMPANY" ? "border-white bg-white text-slate-900 shadow-sm" : "border-transparent text-slate-500 hover:text-slate-700"}`}
                        >
                          <Building2 className="h-3.5 w-3.5" aria-hidden="true" />
                          Empresa
                        </button>
                      </div>

                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      <div className="min-w-0">
                        <label htmlFor="public-order-document" className="sr-only">{buyerUiType === "COMPANY" ? "NIT opcional" : "Cédula opcional"}</label>
                        <input
                          id="public-order-document"
                          type="text"
                          placeholder={buyerUiType === "COMPANY" ? "NIT (Opcional)" : "Cédula (Opcional)"}
                          value={buyerNit}
                          onChange={(event) => setBuyerNit(event.target.value)}
                          className="h-11 w-full min-w-0 rounded-xl border border-sky-200 bg-white px-3 text-sm font-semibold text-neutral-800 outline-none transition placeholder:text-neutral-400 focus:border-[#0B3F64] focus:ring-2 focus:ring-[#0B3F64]/10"
                        />
                      </div>
                      <div className="min-w-0">
                        <label htmlFor="public-order-email" className="sr-only">Correo opcional</label>
                        <input
                          id="public-order-email"
                          type="email"
                          placeholder="Correo (Opcional)"
                          value={buyerEmail}
                          onChange={(event) => setBuyerEmail(event.target.value)}
                          className="h-11 w-full min-w-0 rounded-xl border border-sky-200 bg-white px-3 text-sm font-semibold text-neutral-800 outline-none transition placeholder:text-neutral-400 focus:border-[#0B3F64] focus:ring-2 focus:ring-[#0B3F64]/10"
                        />
                      </div>
                    </div>

                    {hasFiscalConfiguration && buyerUiType === "COMPANY" && (
                        <div className="grid grid-cols-2 gap-2">
                          <button
                            type="button"
                            aria-pressed={buyerIsLegalEntity}
                            onClick={() => setBuyerIsLegalEntity((current) => !current)}
                            className={`min-h-10 rounded-xl border px-2.5 py-2 text-center text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0B3F64] ${buyerIsLegalEntity ? "border-[#0B3F64] bg-white text-[#0B3F64] shadow-sm" : "border-slate-200 bg-white/70 text-slate-600 hover:border-[#0B3F64]"}`}
                          >
                            Jurídica
                          </button>
                          <button
                            type="button"
                            aria-pressed={buyerIsLargeTaxpayer}
                            aria-disabled={buyerIsSelfWithholder}
                            disabled={buyerIsSelfWithholder}
                            onClick={() => {
                              const flags = toggleBuyerFiscalFlag(
                                {
                                  isGranContribuyente: buyerIsLargeTaxpayer,
                                  isAutorretenedor: buyerIsSelfWithholder,
                                },
                                "GRAN",
                              );
                              setBuyerIsLargeTaxpayer(flags.isGranContribuyente);
                              setBuyerIsSelfWithholder(flags.isAutorretenedor);
                            }}
                            className={`min-h-10 rounded-xl border px-2.5 py-2 text-center text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0B3F64] ${buyerIsLargeTaxpayer ? "border-[#0B3F64] bg-white text-[#0B3F64] shadow-sm" : "border-slate-200 bg-white/70 text-slate-600 hover:border-[#0B3F64]"} ${buyerIsSelfWithholder ? "cursor-not-allowed opacity-45" : ""}`}
                          >
                            Gran contribuyente
                          </button>
                          <button
                            type="button"
                            aria-pressed={buyerIsSelfWithholder}
                            aria-disabled={buyerIsLargeTaxpayer}
                            disabled={buyerIsLargeTaxpayer}
                            onClick={() => {
                              const flags = toggleBuyerFiscalFlag(
                                {
                                  isGranContribuyente: buyerIsLargeTaxpayer,
                                  isAutorretenedor: buyerIsSelfWithholder,
                                },
                                "AUTORRETENEDOR",
                              );
                              setBuyerIsLargeTaxpayer(flags.isGranContribuyente);
                              setBuyerIsSelfWithholder(flags.isAutorretenedor);
                            }}
                            className={`min-h-10 rounded-xl border px-2.5 py-2 text-center text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0B3F64] ${buyerIsSelfWithholder ? "border-[#0B3F64] bg-white text-[#0B3F64] shadow-sm" : "border-slate-200 bg-white/70 text-slate-600 hover:border-[#0B3F64]"} ${buyerIsLargeTaxpayer ? "cursor-not-allowed opacity-45" : ""}`}
                          >
                            Autorretenedor
                          </button>
                          {simpleRegimeSalesEnabled && (
                            <button
                              type="button"
                              aria-pressed={buyerIsRegimenSimple}
                              onClick={() => setBuyerIsRegimenSimple((current) => !current)}
                              className={`min-h-10 rounded-xl border px-2.5 py-2 text-center text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0B3F64] ${buyerIsRegimenSimple ? "border-[#0B3F64] bg-white text-[#0B3F64] shadow-sm" : "border-slate-200 bg-white/70 text-slate-600 hover:border-[#0B3F64]"}`}
                            >
                              Régimen Simple
                            </button>
                          )}
                        </div>
                    )}

                    {hasFiscalConfiguration && (
                      <>
                      <label htmlFor="public-order-ica-municipality" className="sr-only">Municipio ICA</label>
                      <MunicipalitySelect
                        id="public-order-ica-municipality"
                        value={fiscalMunicipalityCode}
                        onChange={setFiscalMunicipalityCode}
                        className="h-11 rounded-xl border-sky-200 px-3 py-0 shadow-none"
                        publicSlug={slug}
                      />
                      <label htmlFor="public-order-reteica" className="sr-only">ReteICA o ICA retenido por mil</label>
                      <input
                        id="public-order-reteica"
                        type="number"
                        min="0"
                        step="0.01"
                        value={reteIcaRateOverride ?? ""}
                        onChange={(event) => setReteIcaRateOverride(
                          event.target.value === "" ? undefined : Number(event.target.value),
                        )}
                        placeholder="ReteICA / ICA retenido (por mil)"
                        className="h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm outline-none transition focus:border-[#0B3F64] focus:ring-1 focus:ring-[#0B3F64]"
                      />
                      </>
                    )}
                  </section>
                )}
              />
            </div>
          </div>
        )}

        {customizingProduct && (
          <div className="fixed inset-0 z-50 flex items-end justify-center p-4 sm:items-center">
            <div
              className="absolute inset-0 bg-black/40"
              onClick={() => {
                setCustomizingProduct(null);
                setEditingCartKey(null);
                setDraftExcludedOptionalIds([]);
              }}
            />

            <div className="relative z-10 w-full max-w-md rounded-3xl border border-neutral-100 bg-white p-5 shadow-2xl">
              <button
                type="button"
                onClick={() => {
                  setCustomizingProduct(null);
                  setEditingCartKey(null);
                  setDraftExcludedOptionalIds([]);
                }}
                className="absolute right-4 top-4 grid h-9 w-9 place-items-center rounded-full text-neutral-400 transition hover:bg-neutral-50 hover:text-neutral-700"
                aria-label="Cerrar personalizacion"
              >
                <X className="h-4 w-4" />
              </button>

              {(customizingProduct.optionGroups?.length ?? 0) > 0 ? (
                <ProductOptionsCustomizer
                  item={customizingProduct}
                  selectedOptionIds={draftSelectedOptionIds}
                  onSelectedOptionIdsChange={setDraftSelectedOptionIds}
                  onConfirm={confirmCustomizedProduct}
                />
              ) : (
                <>
                  <div className="pr-10">
                    <p className="text-[11px] font-semibold uppercase tracking-widest text-emerald-600">
                      Personalizar
                    </p>
                    <h2 className="mt-1 text-lg font-semibold text-neutral-900">
                      {customizingProduct.name}
                    </h2>
                    <p className="mt-1 text-xs font-semibold text-neutral-500">
                      Los opcionales vienen incluidos. Desmarca los que no quieras.
                    </p>
                  </div>

                  {getRequiredRecipeLines(customizingProduct).length > 0 ? (
                    <div className="mt-4 rounded-2xl bg-neutral-50 p-3">
                      <p className="text-[10px] font-semibold uppercase tracking-widest text-neutral-400">
                        Incluye siempre
                      </p>
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        {getRequiredRecipeLines(customizingProduct).map((line) => (
                          <span
                            key={line.ingredientId}
                            className="rounded-full bg-white px-2.5 py-1 text-xs font-medium text-neutral-700 ring-1 ring-neutral-100"
                          >
                            {line.ingredient?.name ?? "Ingrediente"}
                          </span>
                        ))}
                      </div>
                    </div>
                  ) : null}

                  <div className="mt-4 space-y-2">
                    <p className="text-[10px] font-semibold uppercase tracking-widest text-neutral-400">
                      Opcionales
                    </p>
                    {getOptionalRecipeLines(customizingProduct).map((line) => {
                      const checked = !draftExcludedOptionalIds.includes(line.ingredientId);
                      return (
                        <label
                          key={line.ingredientId}
                          className="flex cursor-pointer items-center justify-between gap-3 rounded-2xl border border-neutral-100 px-3 py-3 transition active:scale-[0.99]"
                        >
                          <span className="text-sm font-medium text-neutral-800">
                            {line.ingredient?.name ?? "Ingrediente"}
                          </span>
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={(event) => {
                              setDraftExcludedOptionalIds((prev) => {
                                if (event.target.checked) {
                                  return prev.filter((id) => id !== line.ingredientId);
                                }
                                return Array.from(new Set([...prev, line.ingredientId]));
                              });
                            }}
                            className="h-5 w-5 rounded border-neutral-300 text-emerald-600 focus:ring-emerald-500"
                          />
                        </label>
                      );
                    })}
                  </div>

                  {draftExcludedOptionalIds.length > 0 ? (
                    <p className="mt-3 text-xs font-semibold text-neutral-500">
                      Sin:{" "}
                      {draftExcludedOptionalIds
                        .map(
                          (id) =>
                            customizingProduct.recipes?.find((line) => line.ingredientId === id)
                              ?.ingredient?.name,
                        )
                        .filter(Boolean)
                        .join(", ")}
                    </p>
                  ) : null}

                  <button
                    type="button"
                    onClick={confirmCustomizedProduct}
                    className="mt-5 flex h-12 w-full items-center justify-center gap-2 rounded-2xl bg-emerald-500 text-sm font-semibold text-white shadow-md transition hover:bg-emerald-600 active:scale-[0.99]"
                  >
                    <ShoppingBag className="h-4 w-4" />
                    Agregar al carrito
                  </button>
                </>
              )}
            </div>
          </div>
        )}

        <ReservationDrawer
          open={!!selectedService}
          onClose={resetReservationUi}
          itemId={selectedService?.id}
          businessSlug={slug}
          title={selectedService?.name}
          selectedDateValue={selectedDateKey}
          serviceDurationMinutes={selectedService?.durationMinutes}
        />

        <AppointmentLookupModal
          open={showAppointmentLookup}
          onClose={() => setShowAppointmentLookup(false)}
          slug={slug}
          businessName={businessName}
        />

        <ProductDetailOverlay
          open={!!selectedProduct}
          item={selectedProduct}
          businessName={businessName}
          businessLogoUrl={businessLogoUrl}
          onShare={handleShareItem}
          preview={preview}
          onClose={closeProductDetail}
          onPrimaryAction={() => {
            if (!selectedProduct) return;
            if (preview) {
              toast("Modo administrador: las compras/reservas están deshabilitadas");
              return;
            }
            if (requiresItemAppointment(selectedProduct)) {
              const itemToReserve = selectedProduct;
              closeProductDetail();
              setSelectedService(itemToReserve);
            } else {
              openCustomizationOrAdd(selectedProduct);
              closeProductDetail();
            }
          }}
        />

        <Footer config={footerConfig} />
      </div>
      {canReturnToLogin && (
        <LoginReturnHint
          onClick={() => startLoginTransition()}
          disabled={hasOpenOverlay || isNavigationSettling}
        />
      )}
    </div>
  );
}

function ProductOptionsCustomizer({
  item,
  selectedOptionIds,
  onSelectedOptionIdsChange,
  onConfirm,
}: {
  item: Item;
  selectedOptionIds: string[];
  onSelectedOptionIdsChange: (ids: string[]) => void;
  onConfirm: () => void;
}) {
  const selectedSet = useMemo(() => new Set(selectedOptionIds), [selectedOptionIds]);
  const selectedOptions = useMemo(
    () =>
      (item.optionGroups ?? []).flatMap((group) =>
        group.options.filter((option) => selectedSet.has(option.id)),
      ),
    [item.optionGroups, selectedSet],
  );
  const finalPrice = publicLinePrice(item.price, selectedOptions.map((option) => option.priceDelta));

  const validationMessage = useMemo(() => {
    for (const group of item.optionGroups ?? []) {
      const count = group.options.filter((option) => selectedSet.has(option.id)).length;
      const min = Math.max(group.required ? 1 : 0, group.minSelections ?? 0);
      if (count < min) return `Completa: ${group.title}`;
      if (group.maxSelections != null && count > group.maxSelections) {
        return `Máximo ${group.maxSelections}: ${group.title}`;
      }
    }
    return null;
  }, [item.optionGroups, selectedSet]);

  const toggleOption = (group: PublicOptionGroup, option: PublicOption) => {
    if (option.hasStock === false) return; // Prevent selection of out-of-stock options
    const next = new Set(selectedSet);
    const checked = next.has(option.id);
    if (checked) {
      if (option.selectedByDefault && !option.removable) return;
      next.delete(option.id);
    } else if (group.maxSelections === 1) {
      for (const groupOption of group.options) next.delete(groupOption.id);
      next.add(option.id);
    } else {
      const currentCount = group.options.filter((groupOption) =>
        next.has(groupOption.id),
      ).length;
      if (group.maxSelections != null && currentCount >= group.maxSelections) return;
      next.add(option.id);
    }
    onSelectedOptionIdsChange(Array.from(next));
  };

  return (
    <div className="-m-5 flex max-h-[86vh] flex-col overflow-hidden bg-white sm:rounded-3xl">
      <div className="px-5 pb-3 pt-5">
        <p className="text-[11px] font-semibold uppercase tracking-widest text-orange-500">
          Personalizar
        </p>
        <h2 className="mt-1 pr-10 text-lg font-semibold text-neutral-900">
          {item.name}
        </h2>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-28 pt-2">
        {(item.optionGroups ?? []).map((group, index) => (
          <section key={group.id} className="mb-7">
            <div className="mb-3">
              <p className="text-[11px] font-black uppercase tracking-[0.18em] text-neutral-400">
                {index + 1}. {group.title}
              </p>
              {group.description?.trim() ? (
                <p className="mt-1 text-xs font-medium text-neutral-500">
                  {group.description.trim()}
                </p>
              ) : null}
            </div>

            <div className="grid grid-cols-2 gap-3">
              {group.options.map((option) => {
                const checked = selectedSet.has(option.id);
                const isOutOfStock = option.hasStock === false;
                const isStructurallyUnavailable =
                  option.availabilityStatus === "UNAVAILABLE";
                return (
                  <button
                    key={option.id}
                    type="button"
                    disabled={isOutOfStock}
                    onClick={() => toggleOption(group, option)}
                    className={[
                      "flex min-h-[54px] items-center gap-2 rounded-xl border px-3 py-2 text-left transition",
                      isOutOfStock
                        ? "border-neutral-100 bg-neutral-50/70 text-neutral-400 cursor-not-allowed opacity-60"
                        : checked
                          ? "border-orange-400 bg-orange-50 text-orange-900 active:scale-[0.99]"
                          : "border-neutral-200 bg-white text-neutral-700 active:scale-[0.99]",
                    ].join(" ")}
                  >
                    {!isOutOfStock && (
                      <span
                        className={[
                          "grid h-5 w-5 shrink-0 place-items-center rounded-md border text-[12px] font-bold",
                          checked
                            ? "border-orange-500 bg-orange-500 text-white"
                            : "border-neutral-200 bg-white text-transparent",
                        ].join(" ")}
                      >
                        ✓
                      </span>
                    )}
                    <span className="min-w-0 flex-1">
                      <span className={["block text-sm font-semibold leading-tight", isOutOfStock ? "text-neutral-400 line-through" : "text-neutral-900"].join(" ")}>
                        {option.name}
                      </span>
                      {isOutOfStock ? (
                        <span className="mt-0.5 block text-[10px] font-bold text-rose-500 uppercase tracking-wider">
                          {isStructurallyUnavailable
                            ? "No disponible"
                            : "Sin stock"}
                        </span>
                      ) : item.price != null && option.priceDelta != null && option.priceDelta > 0 ? (
                        <span className="mt-0.5 block text-[11px] font-semibold text-orange-600">
                          +{formatCop(option.priceDelta)}
                        </span>
                      ) : null}
                    </span>
                  </button>
                );
              })}
            </div>
          </section>
        ))}
      </div>

      <div className="absolute inset-x-0 bottom-0 bg-white/95 px-4 pb-4 pt-3 shadow-[0_-10px_24px_rgba(15,23,42,0.08)] backdrop-blur">
        {validationMessage ? (
          <p className="mb-2 text-center text-xs font-semibold text-orange-700">
            {validationMessage}
          </p>
        ) : null}
        <button
          type="button"
          onClick={onConfirm}
          disabled={!!validationMessage}
          className="flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-orange-500 text-sm font-bold text-white shadow-md transition hover:bg-orange-600 active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-50"
        >
          <ShoppingBag className="h-4 w-4" />
          Añadir selección - {publicPriceLabel(finalPrice)}
        </button>
      </div>
    </div>
  );
}

function ProductCard({
  item,
  onOpen,
  onPlus,
  preview,
}: {
  item: Item;
  onOpen: () => void;
  onPlus: () => void;
  preview?: boolean;
}) {
  const images = item.images ?? [];
  const imageCount = images.length;
  const showCarousel = imageCount > 1;
  const [currentImageIndex, setCurrentImageIndex] = useState(0);
  const imageUrl = images[currentImageIndex]?.url ?? images[0]?.url;
  const badges = getItemBadges(item);

  const cardRef = useRef<HTMLDivElement | null>(null);
  const [isInCenterBand, setIsInCenterBand] = useState(false);

  useEffect(() => {
    setCurrentImageIndex(0);
  }, [item.id]);

  useEffect(() => {
    if (!showCarousel) return;
    const node = cardRef.current;
    if (!node || typeof IntersectionObserver === "undefined") return;

    const observer = new IntersectionObserver(
      ([entry]) => {
        setIsInCenterBand(entry.isIntersecting);
      },
      {
        rootMargin: "-25% 0px -25% 0px",
        threshold: 0.3,
      }
    );

    observer.observe(node);
    return () => observer.disconnect();
  }, [showCarousel]);

  useEffect(() => {
    if (!showCarousel || !isInCenterBand) {
      setCurrentImageIndex(0);
      return;
    }

    const DURATION = 3000;
    const id = window.setInterval(() => {
      setCurrentImageIndex((prev) => (prev + 1) % imageCount);
    }, DURATION);

    return () => window.clearInterval(id);
  }, [showCarousel, isInCenterBand, imageCount]);

  return (
    <div ref={cardRef} className="flex w-full max-w-[220px] flex-col select-none">
      <style>{`
        @keyframes storeCarouselProgress {
          from { width: 0%; }
          to { width: 100%; }
        }
      `}</style>
      <div className="relative overflow-hidden rounded-3xl bg-neutral-100">
        <div
          role="button"
          tabIndex={0}
          onClick={onOpen}
          onKeyDown={(event) => {
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              onOpen();
            }
          }}
          className="block w-full cursor-pointer"
          aria-label={`Ver ${item.name}`}
        >
          <div className="relative aspect-[270/378] w-full overflow-hidden">
            {images.length > 0 ? (
              <div
                className="flex h-full w-full transition-transform duration-500 ease-out"
                style={{
                  transform: `translateX(-${currentImageIndex * 100}%)`,
                }}
              >
                {images.map((img, idx) => (
                  <div key={img.id ?? `${item.id}-img-${idx}`} className="h-full w-full shrink-0 relative">
                    <img
                      src={img.url}
                      alt={`${item.name} ${idx + 1}`}
                      className="h-full w-full object-cover select-none"
                      loading={idx === 0 ? "eager" : "lazy"}
                    />
                  </div>
                ))}
              </div>
            ) : (
              <div className="h-full w-full bg-neutral-200" />
            )}

            {badges.length ? (
              <div className="absolute bottom-3 left-3 z-20 flex flex-col gap-1">
                {badges.map((badge) => (
                  <div
                    key={`${badge.text}-${badge.color}`}
                    className="rounded-xl px-3 py-1 text-[8px] font-semibold uppercase shadow-sm"
                    style={{ background: badge.color, color: getContrastColor(badge.color) }}
                  >
                    {badge.text}
                  </div>
                ))}
              </div>
            ) : null}

            {showCarousel && (
              <div className="absolute left-3 right-3 top-3 z-20 flex gap-1.5 pointer-events-auto drop-shadow-sm">
                {images.map((image, index) => {
                  const isActive = index === currentImageIndex;
                  const isCompleted = index < currentImageIndex;

                  return (
                    <button
                      key={image.id ?? `${item.id}-seg-${index}`}
                      type="button"
                      onClick={(event) => {
                        event.preventDefault();
                        event.stopPropagation();
                        setCurrentImageIndex(index);
                      }}
                      className="h-1 flex-1 rounded-full bg-black/25 overflow-hidden relative cursor-pointer backdrop-blur-[2px]"
                      aria-label={`Imagen ${index + 1}`}
                    >
                      <div
                        key={`${item.id}-${index}-${currentImageIndex}`}
                        className="h-full rounded-full bg-white"
                        style={
                          isActive
                            ? {
                              animation: "storeCarouselProgress 3000ms linear forwards",
                            }
                            : isCompleted
                              ? { width: "100%" }
                              : { width: "0%" }
                        }
                      />
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        <button
          type="button"
          disabled={preview}
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            onPlus();
          }}
          className="absolute bottom-3 right-3 z-20 flex h-11 w-11 items-center justify-center rounded-full bg-white text-slate-950 shadow-md ring-1 ring-black/5 transition hover:scale-105 active:scale-95 disabled:cursor-not-allowed disabled:opacity-50"
          aria-label={requiresItemAppointment(item) ? "Reservar" : "Agregar al carrito"}
        >
          <Plus className="h-5 w-5" />
        </button>
      </div>

      <div className="mt-3 px-1">
        <div className="truncate text-[15px] font-semibold leading-[1.2] text-[#0f172a]">
          {item.name}
        </div>
        {item.type === "SERVICE" && !requiresItemAppointment(item) && <p className="text-xs text-slate-500">Servicio sin cita</p>}
        {requiresItemAppointment(item) && item.durationMinutes && (
          <div className="mt-[2px] text-[11px] font-medium text-neutral-500 flex items-center gap-1">
            <span>🕒</span>
            <span>{formatDuration(item.durationMinutes)}</span>
          </div>
        )}
        {item.description?.trim() ? (
          <div className="mt-[2px] text-[11px] font-medium text-slate-500 [display:-webkit-box] [-webkit-line-clamp:1] [-webkit-box-orient:vertical] overflow-hidden">
            {item.description.trim()}
          </div>
        ) : null}
        <div className="mt-1 text-[16px] font-semibold text-black">
          {publicPriceLabel(item.price)}
        </div>
      </div>
    </div>
  );
}

function ProductDetailOverlay({
  open,
  item,
  businessName,
  businessLogoUrl,
  onShare,
  preview,
  onClose,
  onPrimaryAction,
}: {
  open: boolean;
  item: Item | null;
  businessName: string;
  businessLogoUrl?: string | null;
  onShare?: (item: Item) => void;
  preview: boolean;
  onClose: () => void;
  onPrimaryAction: () => void;
}) {
  const [currentImageIndex, setCurrentImageIndex] = useState(0);

  const images = item?.images ?? [];
  const imageCount = images.length;
  const showCarousel = imageCount > 1;
  const badges = getItemBadges(item);

  useEffect(() => {
    setCurrentImageIndex(0);
  }, [item?.id]);

  const goToIndex = (index: number) => {
    if (!showCarousel) return;
    const clamped = Math.max(0, Math.min(index, imageCount - 1));
    setCurrentImageIndex(clamped);
  };

  const goPrev = () => goToIndex((currentImageIndex - 1 + imageCount) % imageCount);
  const goNext = () => goToIndex((currentImageIndex + 1) % imageCount);

  useEffect(() => {
    if (!open || !showCarousel) return;

    const id = window.setInterval(() => {
      setCurrentImageIndex((prev) => (prev + 1) % imageCount);
    }, 3000);

    return () => window.clearInterval(id);
  }, [open, showCarousel, imageCount]);

  if (!open || !item) return null;

  return (
    <div className="fixed inset-0 z-[1000] bg-black/30 backdrop-blur-sm">
      <button
        type="button"
        className="absolute inset-0"
        onClick={onClose}
        aria-label="Cerrar detalle"
      />

      <div className="relative h-[100dvh] w-full">
        <div className="h-full w-full xl:hidden">
          <ReelLikeProductView
            item={item}
            businessName={businessName}
            businessLogoUrl={businessLogoUrl}
            onShare={onShare}
            onClose={onClose}
            preview={preview}
            onPrimaryAction={onPrimaryAction}
            currentImageIndex={currentImageIndex}
            onSelectImage={goToIndex}
            onPrev={goPrev}
            onNext={goNext}
          />
        </div>

        <div className="hidden h-full xl:flex">
          {/* LEFT: commercial info */}
          <div className="min-w-0 flex-1 bg-white px-12 py-10">
            <div className="h-full overflow-y-auto pr-2 custom-scrollbar">
              <div className="max-w-2xl space-y-8 text-slate-900">
                <div className="flex items-center justify-between gap-4">
                  <button
                    type="button"
                    onClick={onClose}
                    className="inline-flex items-center gap-2 text-sm font-semibold text-emerald-700 hover:text-emerald-800"
                  >
                    <ArrowLeft className="h-4 w-4" />
                    Volver a la tienda
                  </button>

                  <div className="flex items-center gap-3">
                    <div className="flex items-center gap-2 min-w-0">
                      {businessLogoUrl ? (
                        <img
                          src={businessLogoUrl}
                          alt={businessName}
                          className="h-8 w-8 rounded-full object-cover shrink-0 border border-slate-100 shadow-sm"
                        />
                      ) : (
                        <div className="flex h-8 w-8 items-center justify-center rounded-full bg-emerald-100 text-emerald-800 font-bold text-xs shrink-0">
                          {businessName ? businessName.charAt(0).toUpperCase() : <Store className="h-4 w-4" />}
                        </div>
                      )}
                      <span className="font-bold text-sm text-slate-900 truncate">
                        {businessName}
                      </span>
                    </div>

                    {onShare && (
                      <button
                        type="button"
                        onClick={() => onShare(item)}
                        className="flex h-9 w-9 items-center justify-center rounded-full bg-slate-100 text-slate-700 hover:bg-slate-200 transition active:scale-95"
                        title="Compartir producto"
                        aria-label="Compartir producto"
                      >
                        <Share2 className="h-4 w-4" />
                      </button>
                    )}
                  </div>
                </div>

                <div className="space-y-2">
                  <h1 className="text-4xl font-semibold tracking-tight leading-[1.05]">
                    {item.name}
                  </h1>
                </div>

                {badges.length ? (
                  <div className="flex flex-wrap gap-1.5">
                    {badges.map((badge) => (
                      <div
                        key={`${badge.text}-${badge.color}`}
                        className="rounded-xl px-3 py-1 text-[8px] font-semibold uppercase text-white"
                        style={{ background: badge.color }}
                      >
                        {badge.text}
                      </div>
                    ))}
                  </div>
                ) : null}

                <div className="h-px w-full bg-black/5" />

                <div className="flex flex-wrap items-end justify-between gap-8">
                  <div className="min-w-0 flex-1 space-y-2">
                    <div className="text-[11px] font-medium uppercase tracking-wide text-slate-500">
                      PRECIO
                    </div>
                    <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1">
                      <div className="text-2xl font-bold tracking-tight text-slate-900">
                        {publicPriceLabel(item.price)}
                      </div>
                      {item.price != null && item.previousPrice != null &&
                        Number.isFinite(item.previousPrice) &&
                        item.previousPrice > item.price && (
                          <div className="text-base text-slate-400 line-through">
                            ${formatPrice(item.previousPrice)}
                          </div>
                        )}
                    </div>
                    {requiresItemAppointment(item) && item.durationMinutes && (
                      <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-600">
                        <span>🕒 Duración: {formatDuration(item.durationMinutes)}</span>
                      </div>
                    )}
                  </div>

                  <button
                    type="button"
                    disabled={preview}
                    onClick={onPrimaryAction}
                    className="inline-flex h-12 shrink-0 items-center justify-center gap-2 rounded-full bg-[#11d473] px-6 text-sm font-medium text-white shadow-[0_0_24px_rgba(17,212,115,0.35)] transition hover:brightness-95 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {requiresItemAppointment(item) ? (
                      <>
                        Reservar
                        <ArrowRight className="h-4 w-4" />
                      </>
                    ) : (
                      <>
                        <ShoppingBag className="h-4 w-4" />
                        Comprar
                        <ArrowRight className="h-4 w-4" />
                      </>
                    )}
                  </button>
                </div>

                <div className="h-px w-full bg-black/5" />

                {item.description && (
                  <div className="space-y-3">
                    <div className="text-[11px] font-medium uppercase tracking-wide text-slate-500">
                      Descripción
                    </div>
                    <p className="text-[16px] leading-relaxed text-slate-600 whitespace-pre-wrap">
                      {item.description}
                    </p>
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* RIGHT: image only */}
          <div className="flex-1 bg-white">
            <DesktopProductImage
              item={item}
              currentImageIndex={currentImageIndex}
              onSelectImage={goToIndex}
              onPrev={goPrev}
              onNext={goNext}
            />
          </div>
        </div>
      </div>
    </div>
  );
}

function DesktopProductImage({
  item,
  currentImageIndex,
  onSelectImage,
  onPrev,
  onNext,
}: {
  item: Item;
  currentImageIndex: number;
  onSelectImage: (index: number) => void;
  onPrev: () => void;
  onNext: () => void;
}) {
  const images = item.images ?? [];
  const showCarousel = images.length > 1;
  const imageUrl = images[currentImageIndex]?.url ?? images[0]?.url;

  return (
    <div className="h-full w-full overflow-hidden bg-neutral-100">
      <div className="relative h-full w-full overflow-hidden">
        {images.length > 0 ? (
          <div
            className="flex h-full w-full transition-transform duration-500 ease-out"
            style={{
              transform: `translateX(-${currentImageIndex * 100}%)`,
            }}
          >
            {images.map((img, idx) => (
              <div key={img.id ?? `${item.id}-desktop-img-${idx}`} className="h-full w-full shrink-0 relative">
                <img
                  src={img.url}
                  alt={`${item.name} ${idx + 1}`}
                  className="h-full w-full object-cover"
                  draggable={false}
                />
              </div>
            ))}
          </div>
        ) : (
          <div className="h-full w-full bg-neutral-200" />
        )}

        {showCarousel && (
          <>
            <div className="absolute left-6 right-6 top-6 z-10 flex gap-1.5 drop-shadow-[0_2px_10px_rgba(0,0,0,0.25)]">
              {images.map((image, index) => {
                const isActive = index === currentImageIndex;
                const isCompleted = index < currentImageIndex;

                return (
                  <button
                    key={image.id ?? `${item.id}-detail-seg-${index}`}
                    type="button"
                    onClick={(event) => {
                      event.preventDefault();
                      event.stopPropagation();
                      onSelectImage(index);
                    }}
                    className="h-1 flex-1 rounded-full bg-black/25 overflow-hidden relative cursor-pointer backdrop-blur-[2px]"
                    aria-label={`Imagen ${index + 1}`}
                  >
                    <div
                      key={`${item.id}-desktop-${index}-${currentImageIndex}`}
                      className="h-full rounded-full bg-white"
                      style={
                        isActive
                          ? {
                            animation: "storeCarouselProgress 3000ms linear forwards",
                          }
                          : isCompleted
                            ? { width: "100%" }
                            : { width: "0%" }
                      }
                    />
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              onClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
                onPrev();
              }}
              className="absolute left-4 top-1/2 z-10 -translate-y-1/2 flex h-11 w-11 items-center justify-center rounded-full bg-white/80 text-slate-950 shadow-lg ring-1 ring-black/10 backdrop-blur hover:bg-white"
              aria-label="Imagen anterior"
            >
              <ChevronLeft className="h-5 w-5" />
            </button>

            <button
              type="button"
              onClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
                onNext();
              }}
              className="absolute right-4 top-1/2 z-10 -translate-y-1/2 flex h-11 w-11 items-center justify-center rounded-full bg-white/80 text-slate-950 shadow-lg ring-1 ring-black/10 backdrop-blur hover:bg-white"
              aria-label="Siguiente imagen"
            >
              <ChevronRight className="h-5 w-5" />
            </button>
          </>
        )}
      </div>
    </div>
  );
}

function ReelLikeProductView({
  item,
  businessName,
  businessLogoUrl,
  onShare,
  onClose,
  preview,
  onPrimaryAction,
  currentImageIndex,
  onSelectImage,
  onPrev,
  onNext,
}: {
  item: Item;
  businessName: string;
  businessLogoUrl?: string | null;
  onShare?: (item: Item) => void;
  onClose: () => void;
  preview: boolean;
  onPrimaryAction: () => void;
  currentImageIndex: number;
  onSelectImage: (index: number) => void;
  onPrev: () => void;
  onNext: () => void;
}) {
  const images = item.images ?? [];
  const showCarousel = images.length > 1;
  const imageUrl = images[currentImageIndex]?.url ?? images[0]?.url;
  const badges = getItemBadges(item);

  return (
    <div className="flex h-full w-full flex-col overflow-hidden bg-white">
      {/* HEADER: Business Logo, Business Name, Share & Close Buttons */}
      <div className="flex items-center justify-between px-4 py-3 bg-white border-b border-slate-100 shrink-0 z-20">
        <div className="flex items-center gap-2.5 min-w-0">
          {businessLogoUrl ? (
            <img
              src={businessLogoUrl}
              alt={businessName}
              className="h-8 w-8 rounded-full object-cover shrink-0 border border-slate-100 shadow-sm"
            />
          ) : (
            <div className="flex h-8 w-8 items-center justify-center rounded-full bg-emerald-100 text-emerald-800 font-bold text-xs shrink-0">
              {businessName ? businessName.charAt(0).toUpperCase() : <Store className="h-4 w-4" />}
            </div>
          )}
          <span className="font-bold text-sm text-slate-900 truncate">
            {businessName}
          </span>
        </div>

        <div className="flex items-center gap-2">
          {onShare && (
            <button
              type="button"
              onClick={() => onShare(item)}
              className="flex h-9 w-9 items-center justify-center rounded-full bg-slate-100 text-slate-700 hover:bg-slate-200 transition active:scale-95"
              title="Compartir producto"
              aria-label="Compartir producto"
            >
              <Share2 className="h-4 w-4" />
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            className="flex h-9 w-9 items-center justify-center rounded-full bg-slate-100 text-slate-700 hover:bg-slate-200 transition active:scale-95"
            title="Cerrar"
            aria-label="Cerrar"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* IMAGE (full-bleed, no margins, no radius) */}
      <div className="relative w-full bg-neutral-100 overflow-hidden">
        <div className="h-[48vh] min-h-[300px] w-full bg-neutral-100 overflow-hidden">
          {images.length > 0 ? (
            <div
              className="flex h-full w-full transition-transform duration-500 ease-out"
              style={{
                transform: `translateX(-${currentImageIndex * 100}%)`,
              }}
            >
              {images.map((img, idx) => (
                <div key={img.id ?? `${item.id}-mobile-img-${idx}`} className="h-full w-full shrink-0 relative">
                  <img
                    src={img.url}
                    alt={`${item.name} ${idx + 1}`}
                    className="h-full w-full object-cover"
                    draggable={false}
                  />
                </div>
              ))}
            </div>
          ) : (
            <div className="h-full w-full bg-neutral-200" />
          )}
        </div>

        {showCarousel && (
          <>
            <div className="absolute left-3 right-3 top-3 z-10 flex gap-1.5 drop-shadow-[0_2px_10px_rgba(0,0,0,0.25)]">
              {images.map((image, index) => {
                const isActive = index === currentImageIndex;
                const isCompleted = index < currentImageIndex;

                return (
                  <button
                    key={image.id ?? `${item.id}-mobile-seg-${index}`}
                    type="button"
                    onClick={(event) => {
                      event.preventDefault();
                      event.stopPropagation();
                      onSelectImage(index);
                    }}
                    className="h-1 flex-1 rounded-full bg-black/25 overflow-hidden relative cursor-pointer backdrop-blur-[2px]"
                    aria-label={`Imagen ${index + 1}`}
                  >
                    <div
                      key={`${item.id}-mobile-${index}-${currentImageIndex}`}
                      className="h-full rounded-full bg-white"
                      style={
                        isActive
                          ? {
                            animation: "storeCarouselProgress 3000ms linear forwards",
                          }
                          : isCompleted
                            ? { width: "100%" }
                            : { width: "0%" }
                      }
                    />
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              onClick={onPrev}
              className="absolute left-3 top-1/2 z-10 -translate-y-1/2 flex h-10 w-10 items-center justify-center rounded-full bg-white/80 text-slate-950 shadow-lg ring-1 ring-black/10 backdrop-blur hover:bg-white"
              aria-label="Imagen anterior"
            >
              <ChevronLeft className="h-5 w-5" />
            </button>

            <button
              type="button"
              onClick={onNext}
              className="absolute right-3 top-1/2 z-10 -translate-y-1/2 flex h-10 w-10 items-center justify-center rounded-full bg-white/80 text-slate-950 shadow-lg ring-1 ring-black/10 backdrop-blur hover:bg-white"
              aria-label="Siguiente imagen"
            >
              <ChevronRight className="h-5 w-5" />
            </button>
          </>
        )}
      </div>

      {/* FOOTER */}
      <div className="w-full bg-white/85 px-5 py-4 backdrop-blur border-b border-black/5">
        <div className="space-y-2 pb-3">
          <div className="text-[18px] font-semibold leading-tight text-slate-900">
            {item.name}
          </div>

          {badges.length ? (
            <div className="flex flex-wrap gap-1.5">
              {badges.map((badge) => (
                <div
                  key={`${badge.text}-${badge.color}`}
                  className="rounded-xl px-3 py-1 text-[8px] font-semibold uppercase text-white"
                  style={{ background: badge.color }}
                >
                  {badge.text}
                </div>
              ))}
            </div>
          ) : null}
        </div>

        <div className="flex w-full flex-wrap items-center justify-between gap-6">
          <div className="min-w-0 flex-1 space-y-1">
            <div className="text-[11px] font-medium uppercase tracking-wide text-slate-500">
              PRECIO
            </div>
            <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1">
              <div className="text-2xl font-bold tracking-tight text-slate-900">
                {publicPriceLabel(item.price)}
              </div>
              {item.price != null && item.previousPrice != null &&
                Number.isFinite(item.previousPrice) &&
                item.previousPrice > item.price && (
                  <div className="ml-3 text-base text-slate-400 line-through">
                    ${formatPrice(item.previousPrice)}
                  </div>
                )}
            </div>
            {requiresItemAppointment(item) && item.durationMinutes && (
              <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-600 mt-1">
                <span>🕒 Duración: {formatDuration(item.durationMinutes)}</span>
              </div>
            )}
          </div>

          <button
            type="button"
            disabled={preview}
            onClick={onPrimaryAction}
            className="inline-flex h-12 shrink-0 items-center justify-center gap-2 rounded-full bg-[#11d473] px-6 text-sm font-medium text-white shadow-[0_0_24px_rgba(17,212,115,0.35)] transition hover:brightness-95 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50"
          >
            {requiresItemAppointment(item) ? (
              <>
                Reservar
                <ArrowRight className="h-4 w-4" />
              </>
            ) : (
              <>
                <ShoppingBag className="h-4 w-4" />
                Comprar
                <ArrowRight className="h-4 w-4" />
              </>
            )}
          </button>
        </div>
      </div>

      {/* DESCRIPTION */}
      <div className="mx-auto min-h-0 w-full max-w-md overflow-y-auto px-4 pb-6 pt-4 custom-scrollbar">
        <div className="space-y-2 text-slate-900">
          {item.description && (
            <p className="text-[13px] leading-relaxed text-slate-600 whitespace-pre-wrap">
              {item.description}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
