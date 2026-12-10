"use client";

import dynamic from "next/dynamic";
import {
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { AlertTriangle, CheckCircle2, ShoppingBag, LineChart, ClipboardCheck, Plus, CalendarDays, ChevronLeft, ChevronRight } from "lucide-react";
import toast from "react-hot-toast";
import { useRouter, useSearchParams } from "next/navigation";

import type { Sale } from "@/src/types/sales";

import AppHeader from "@/src/components/layout/AppHeader";
import { EmptyStateCard } from "@/src/components/shared/EmptyStateCard";
import SalesList from "@/src/components/sales/SalesList";
import SalesChatComposer, {
  type FiscalSalesFilter,
  type SalesSearchCriterion,
} from "@/src/components/sales/SalesChatComposer";
import SalesFilterModal, { type FilterStatus } from "@/src/components/sales/SalesFilterModal";
import SaleDetailsModal from "@/src/components/sales/SaleDetailsModal";
const SaleReceiptModal = dynamic(() => import("@/src/components/sales/SaleReceiptModal"), { ssr: false });
const SaleDocumentModal = dynamic(() => import("@/src/components/sales/SaleDocumentModal"), { ssr: false });
const QuotationDocumentModal = dynamic(() => import("@/src/components/sales/QuotationDocumentModal"), { ssr: false });
import FiscalDocumentDetailModal from "@/src/components/sales/FiscalDocumentDetailModal";
import ElectronicInvoiceConfirmModal from "@/src/components/sales/ElectronicInvoiceConfirmModal";
import { canSubmitInvoiceStep, cancelInvoiceConfirmation, continueInvoiceConfirmation, firstInvoiceConfirmationStep } from "@/src/lib/sales/manualInvoiceUi";

import { SelectionActionBar } from "@/src/components/shared/selection/SelectionActionBar";
import { buildWhatsAppUrl, formatSaleMessage } from "@/src/lib/whatsapp";
import QuotationList from "@/src/components/sales/QuotationList";
import { listQuotations, transitionQuotation } from "@/src/services/quotations";
import { quotationView, quotationWhatsAppUrl } from "@/src/lib/quotations/quotationPresentation";
import type { Quotation, QuotationAction } from "@/src/types/quotations";
import { completeReservation, markReservationNoShow, confirmSale, cancelSale, listSales, getSale, deleteSale, updateSale, createSale, reverseSale, updateOrderItemOptionalIngredients, type ApiOrder } from "@/src/services/sales";
import { canCancelReservation, reservationCancelPrompt, reservationLink } from "@/src/lib/sales/reservationCancelUi";
import { saveManualService, type ManualServiceAttempt } from "@/src/lib/sales/retrospectiveSale";
import { isNoShow } from "@/src/lib/sales/salePresentation";
import { saleDayKey, type SaleDateBasis } from "@/src/lib/sales/saleDates";
import { dispatchFiscalDocument, downloadFiscalArtifact, generateElectronicInvoice, getFactusConfiguration, listFiscalDocuments, requestCreditNote, retryFiscalDocument } from "@/src/services/fiscalDocuments";
import type { FactusConfigurationView, FiscalDocument } from "@/src/types/fiscal-documents";
import { getCached, invalidateCache } from "@/src/lib/cache";
import { getErrorMessage } from "@/src/lib/errors";
import { AppApiError } from "@/src/lib/api";

import type { BuyerFiscalContext } from "@/src/lib/tax/api";
import { getBusinessDayKey } from "@/src/lib/businessDate";
import DayPickerCalendar, { isSameCalendarDay } from "@/src/components/shared/DayPickerCalendar";
import { useTaxSettings } from "@/src/hooks/useTaxSettings";
import { useFeatureFlags } from "@/src/hooks/useFeatureFlags";
import { getTaxProfile } from "@/src/lib/settings/api";
import { getBusinessProfile, type BusinessLogoProfile } from "@/src/lib/businessLogo";

// ─── MonthPickerPopover (inline, cloned from Dashboard / Nómina) ───────────
function MonthPickerPopover({
  selectedYear,
  selectedMonth,
  onSelect,
}: {
  selectedYear: number;
  selectedMonth: number;
  onSelect: (year: number, month: number) => void;
}) {
  const [open, setOpen] = useState(false);
  const [navYear, setNavYear] = useState(selectedYear);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const handler = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [open]);

  const MONTHS = ["Ene", "Feb", "Mar", "Abr", "May", "Jun", "Jul", "Ago", "Sep", "Oct", "Nov", "Dic"];

  return (
    <div className="relative" ref={ref}>
      <button
        onClick={() => { setNavYear(selectedYear); setOpen((o) => !o); }}
        className="flex items-center gap-1.5 rounded-xl bg-white/80 px-3 py-1.5 text-xs font-semibold text-slate-700 shadow-sm ring-1 ring-slate-200 hover:bg-slate-50 transition"
      >
        <CalendarDays className="h-3.5 w-3.5 text-[#0B3F64]" />
        {MONTHS[selectedMonth - 1]} {selectedYear}
      </button>

      {open && (
        <div className="absolute right-0 top-[calc(100%+8px)] z-50 w-64 rounded-2xl border border-black/5 bg-white p-3 shadow-xl">
          {/* Navegador de año */}
          <div className="mb-3 flex items-center justify-between">
            <button onClick={() => setNavYear((y) => y - 1)} className="rounded-lg p-1 hover:bg-slate-100">
              <ChevronLeft className="h-4 w-4 text-slate-500" />
            </button>
            <span className="text-sm font-semibold text-slate-800">{navYear}</span>
            <button onClick={() => setNavYear((y) => y + 1)} className="rounded-lg p-1 hover:bg-slate-100">
              <ChevronRight className="h-4 w-4 text-slate-500" />
            </button>
          </div>
          {/* Grilla de meses 3x4 */}
          <div className="grid grid-cols-3 gap-1.5">
            {MONTHS.map((m, i) => {
              const isSelected = navYear === selectedYear && i + 1 === selectedMonth;
              return (
                <button
                  key={m}
                  onClick={() => { onSelect(navYear, i + 1); setOpen(false); }}
                  className={`rounded-xl py-1.5 text-xs font-medium transition ${isSelected
                    ? "bg-[#0B3F64] text-white shadow-sm"
                    : "border border-neutral-100 bg-white text-slate-700 hover:bg-neutral-50"
                    }`}
                >
                  {m}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

function mapOrderToSale(order: ApiOrder): Sale {
  console.log(`[mapOrderToSale] order id:${order.id} origin:${order.origin}`);

  const items = order.items.map((it) => {
    const unitPrice = it.unitPrice ?? it.price;

    return {
      orderItemId: it.orderItemId,
      itemId: it.itemId,
      qty: it.qty,
      name: it.name,
      unitPrice,
      price: it.price ?? unitPrice * it.qty,
      durationMin: it.durationMin,
      itemInventoryMode: it.itemInventoryMode,
      excludedOptionalIngredientIds: it.excludedOptionalIngredientIds ?? [],
      optionSelections: (it.options ?? [])
        .filter((option) => option.groupId && option.optionId && option.action)
        .map((option) => ({
          groupId: option.groupId!,
          optionId: option.optionId!,
          action: option.action!,
        })),
      options: it.options ?? [],
      recipe: it.recipe ?? [],
    };
  });

  const total =
    order.total ??
    items.reduce((sum, it) => sum + it.unitPrice * it.qty, 0);
  const fiscalContext = order.fiscalContext
    ? {
      ...order.fiscalContext,
      buyerIsRegimenSimple: Boolean(order.fiscalContext.buyerIsRegimenSimple),
    }
    : null;

  return {
    id: order.id,
    sourceType: order.sourceType,
    customerName: order.customerName,
    customerWhatsapp: order.customerWhatsapp,
    paymentMethod: order.paymentMethod,
    type: order.type,
    status: order.status as Sale["status"],
    allowedActions: order.allowedActions,
    blockedActions: order.blockedActions,
    reservationStatus: order.reservationStatus,
    confirmedAt: order.confirmedAt,
    completedAt: order.completedAt,
    cancelledAt: order.cancelledAt,
    cancelReason: order.cancelReason ?? null,
    commercialPolicyVersion: order.commercialPolicyVersion ?? null,
    countsAsSale: order.countsAsSale,
    inventoryPostedAt: order.inventoryPostedAt ?? null,
    accountingPostedAt: order.accountingPostedAt ?? null,
    requiresLegacyInvoiceWarning: order.requiresLegacyInvoiceWarning ?? true,
    origin: order.origin,
    createdAt: order.createdAt,
    scheduledAt: order.scheduledAt,
    reservationPublicToken: order.reservationPublicToken ?? null,
    fiscalSummary: order.fiscalSummary ?? null,
    fiscalContext,
    taxLines: order.taxLines ?? null,
    total,
    items,
  };
}

// The backend decides what is a realized sale; a policy 2 CONFIRMED booking is not one.
// Older payloads without the flag keep the historical status rule.
function isRealizedSale(sale: Sale) {
  return sale.countsAsSale ?? ["CERRADO", "CONFIRMADO", "FINALIZADA"].includes(sale.status);
}

function isDeletionBlockedByPostedInventory(sale: Sale) {
  return !sale.allowedActions?.includes("delete");
}

const SALE_SAVE_ERROR_FALLBACK =
  "No se pudo guardar la venta. Revisá los datos e intentá nuevamente.";

function translateKnownSaleError(message: string): string | null {
  const normalized = message.toLowerCase();

  if (normalized.includes("buyeremail") || normalized.includes("buyer email")) {
    return "Ingresá un correo electrónico válido.";
  }

  if (
    normalized.includes("buyerdocument") ||
    normalized.includes("buyer document") ||
    normalized.includes("documentnumber")
  ) {
    return "Ingresá el número de identificación.";
  }

  if (
    normalized.includes("buyerphone") ||
    normalized.includes("buyer phone") ||
    normalized.includes("buyerwhatsapp") ||
    normalized.includes("customerwhatsapp") ||
    normalized.includes("customer phone")
  ) {
    return "Ingresá un número de teléfono válido.";
  }

  if (normalized.includes("buyername") || normalized.includes("buyer name")) {
    return "Ingresá el nombre del comprador.";
  }

  return null;
}

function getSaleSaveErrorMessage(error: unknown) {
  const apiError = error instanceof AppApiError ? error : null;
  if (apiError?.details?.code === "WALK_IN_NOT_ALLOWED") {
    return "Este servicio requiere reserva previa. Elegí un horario futuro o habilitá «Añadir sin cita previa» en Mi negocio.";
  }
  const backendMessage = apiError?.details?.message;
  const messages = Array.isArray(backendMessage)
    ? backendMessage.filter((message): message is string => typeof message === "string")
    : typeof backendMessage === "string"
      ? [backendMessage]
      : typeof apiError?.message === "string"
        ? [apiError.message]
        : error instanceof Error
          ? [error.message]
          : [];

  const translated = messages
    .map(translateKnownSaleError)
    .filter((message): message is string => Boolean(message));

  return translated.length > 0
    ? [...new Set(translated)].join(" ")
    : SALE_SAVE_ERROR_FALLBACK;
}

function formatDisplayMoney(value: number) {
  return new Intl.NumberFormat("es-AR", {
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  }).format(value ?? 0);
}

function getCalendarBusinessDayKey(date: Date) {
  return getBusinessDayKey(
    new Date(date.getFullYear(), date.getMonth(), date.getDate(), 12),
  );
}

function VentaPageContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const handledDeepLinkRef = useRef<string | null>(null);
  const deepLinkRequestRef = useRef(0);
  const highlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const saleElementsRef = useRef(new Map<string, HTMLDivElement>());
  const { taxSettingsEnabled } = useTaxSettings();
  const { simpleRegimeSalesEnabled } = useFeatureFlags();
  const [hasHistoricalSimpleResponsibility, setHasHistoricalSimpleResponsibility] = useState(false);
  const [hasResponsibility52, setHasResponsibility52] = useState(false);
  const [factusConfiguration, setFactusConfiguration] = useState<FactusConfigurationView | null>(null);
  const [q, setQ] = useState("");

  useEffect(() => {
    getTaxProfile()
      .then((profile) => {
        setHasHistoricalSimpleResponsibility(
          Boolean(profile?.responsibilities?.some((item: any) => item.responsibility?.code === "47")),
        );
        setHasResponsibility52(
          Boolean(profile?.responsibilities?.some((item: any) => item.responsibility?.code === "52")),
        );
      })
      .catch(() => {
        setHasHistoricalSimpleResponsibility(false);
        setHasResponsibility52(false);
      })
      .finally(() => undefined);
  }, []);

  useEffect(() => {
    void getFactusConfiguration().then(setFactusConfiguration).catch(() => setFactusConfiguration(null));
  }, []);

  const salesBlockedBySimpleRegime =
    !simpleRegimeSalesEnabled && hasHistoricalSimpleResponsibility;

  // ── Lazy initializers para consistencia con el Dashboard ──────────────────
  const [selectedDate, setSelectedDate] = useState<Date>(() => new Date());
  const [filterYear, setFilterYear] = useState<number>(() => new Date().getFullYear());
  const [filterMonth, setFilterMonth] = useState<number>(() => new Date().getMonth() + 1);
  const [viewMode, setViewMode] = useState<"MONTH" | "DAILY">("DAILY");
  const [dateBasis, setDateBasis] = useState<SaleDateBasis>("REGISTRO");

  // today como referencia estable (sin useMemo para evitar desajustes)
  const todayRef = useRef(new Date());
  const today = todayRef.current;

  const [sales, setSales] = useState<Sale[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [confirmingSaleId, setConfirmingSaleId] = useState<string | null>(null);
  const [detailsSale, setDetailsSale] = useState<Sale | null>(null);
  const [receiptSale, setReceiptSale] = useState<Sale | null>(null);
  const [documentView, setDocumentView] = useState<{ sale: Sale; kind: "quotation" | "delivery" } | null>(null);
  const [quotations, setQuotations] = useState<Quotation[]>([]);
  const [quotationDoc, setQuotationDoc] = useState<Quotation | null>(null);
  const [receiptFiscalDocument, setReceiptFiscalDocument] = useState<FiscalDocument | null>(null);
  const [fiscalDocuments, setFiscalDocuments] = useState<FiscalDocument[]>([]);
  const [fiscalDocumentsStatus, setFiscalDocumentsStatus] = useState<"loading" | "loaded" | "error">("loading");
  const electronicInvoicingEnabled = hasResponsibility52 || fiscalDocuments.length > 0;
  const [manualInvoiceSale, setManualInvoiceSale] = useState<Sale | null>(null);
  const [manualInvoiceStep, setManualInvoiceStep] = useState<"warning" | "confirm" | "sending" | null>(null);
  const [generatingInvoiceSaleId, setGeneratingInvoiceSaleId] = useState<string | null>(null);
  const manualInvoiceBusyRef = useRef(false);
  const [fiscalDetail, setFiscalDetail] = useState<FiscalDocument | null>(null);
  const [fiscalFilterActive, setFiscalFilterActive] = useState(false);
  const [fiscalStatusFilter, setFiscalStatusFilter] = useState<FiscalSalesFilter>("ALL");
  const [searchCriterion, setSearchCriterion] = useState<SalesSearchCriterion>("GENERAL");
  const [includeCancelledSales, setIncludeCancelledSales] = useState(false);
  const [receiptBusiness, setReceiptBusiness] = useState<BusinessLogoProfile | null>(null);
  const [selectedSale, setSelectedSale] = useState<Sale | null>(null);
  const [editingSale, setEditingSale] = useState<Sale | null>(null);
  const [pendingDeepLinkSaleId, setPendingDeepLinkSaleId] = useState<
    string | null
  >(null);
  const [highlightedSaleId, setHighlightedSaleId] = useState<string | null>(
    null,
  );

  const [filterStatus, setFilterStatus] = useState<FilterStatus>("ALL");
  const [filterOpen, setFilterOpen] = useState(false);
  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const initialScrollDone = useRef(false);
  const [pendingSmoothScroll, setPendingSmoothScroll] = useState(false);
  const artifactPollingAttemptsRef = useRef(new Map<string, number>());

  useEffect(() => {
    let active = true;

    getCached("business-profile", 5 * 60 * 1000, getBusinessProfile)
      .then((profile) => {
        if (active) setReceiptBusiness(profile);
      })
      .catch(() => {
        if (active) setReceiptBusiness(null);
      });

    return () => {
      active = false;
    };
  }, []);

  const scrollToBottom = useCallback((behavior: ScrollBehavior = "auto") => {
    bottomRef.current?.scrollIntoView({
      block: "end",
      behavior,
    });
  }, []);

  const manualServiceAttempt = useRef<ManualServiceAttempt>(null);
  const createInFlight = useRef(false);

  const showConfirmation = (
    title: string,
    actionLabel: string,
    onAction: () => void,
    variant: 'emerald' | 'rose' = 'emerald',
    dismissLabel = 'Cancelar',
    message?: string,
    onDismiss?: () => void,
  ) => {
    toast.custom((t) => (
      <div className={`${t.visible ? 'animate-in fade-in slide-in-from-top-4' : 'animate-out fade-out slide-out-to-top-2'} max-w-xs w-full bg-white shadow-2xl rounded-2xl border border-neutral-100 p-4 pointer-events-auto`}>
        <div className="flex items-start gap-3">
          <div className={`mt-0.5 h-8 w-8 shrink-0 rounded-full flex items-center justify-center ${variant === 'rose' ? 'bg-rose-50 text-rose-500' : 'bg-emerald-50 text-emerald-500'}`}>
            {message ? <CheckCircle2 size={16} /> : <AlertTriangle size={16} />}
          </div>
          <div className="flex-1 min-w-0">
            <p className={`text-[13px] font-medium text-neutral-800 leading-tight ${message ? 'mb-1 font-semibold' : 'mb-3'}`}>{title}</p>
            {message && <p className="text-[12px] text-neutral-600 leading-snug mb-3">{message}</p>}
            <div className="flex items-center gap-2">
              <button
                // remove, not dismiss: dismiss queues a 1 s removal by id that also killed a
                // confirmation reopened within that second (same id) — the dialog never showed.
                onClick={() => { toast.remove(t.id); onDismiss?.(); }}
                className="flex-1 h-9 rounded-xl bg-neutral-50 text-neutral-500 text-[11px] font-medium uppercase tracking-wider hover:bg-neutral-100 transition"
              >
                {dismissLabel}
              </button>
              <button
                onClick={() => {
                  toast.remove(t.id);
                  onAction();
                }}
                className={`flex-1 h-9 rounded-xl text-white text-[11px] font-medium uppercase tracking-wider shadow-sm transition ${variant === 'rose' ? 'bg-rose-500 hover:bg-rose-600' : 'bg-emerald-500 hover:bg-emerald-600'}`}
              >
                {actionLabel}
              </button>
            </div>
          </div>
        </div>
      </div>
    ), { id: 'sale-action-confirm', position: 'top-center', duration: Infinity });
  };

  const loadOrders = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);

      // The backend omits cancelled sales unless asked; the "Canceladas" filter needs them.
      const data = await listSales({ includeCancelled: includeCancelledSales || filterStatus === "CANCELLED" || filterStatus === "NO_SHOW" });
      setSales(data.map(mapOrderToSale));
    } catch (err) {
      console.error(err);
      setError("No se pudieron cargar las ventas");
    } finally {
      setLoading(false);
    }
  }, [includeCancelledSales, filterStatus]);

  useEffect(() => {
    loadOrders();
  }, [loadOrders]);

  const refreshFiscalDocuments = useCallback(async () => {
    try {
      const documents = await listFiscalDocuments();
      setFiscalDocuments(documents);
      setFiscalDocumentsStatus("loaded");
      return documents;
    } catch (error) {
      setFiscalDocumentsStatus("error");
      throw error;
    }
  }, []);

  useEffect(() => {
    void refreshFiscalDocuments().catch(() => undefined);
  }, [refreshFiscalDocuments]);

  const invoicesByOrder = useMemo(() => {
    const result = new Map<string, FiscalDocument>();
    fiscalDocuments
      .filter((document) => document.type === "INVOICE")
      .forEach((document) => result.set(document.orderId, document));
    return result;
  }, [fiscalDocuments]);

  const creditNotesByInvoice = useMemo(() => {
    const result = new Map<string, FiscalDocument>();
    fiscalDocuments
      .filter((document) => document.type === "CREDIT_NOTE" && document.parentDocumentId)
      .forEach((document) => result.set(document.parentDocumentId!, document));
    return result;
  }, [fiscalDocuments]);

  useEffect(() => {
    if (!fiscalDocuments.length) return;
    const hasInFlightDocument = fiscalDocuments.some((document) =>
      ["PENDING", "PROCESSING", "SUBMITTED_PENDING_DIAN"].includes(document.status),
    );
    const documentsAwaitingArtifacts = fiscalDocuments.filter((document) => {
      const artifactKinds = new Set(document.artifacts.map((artifact) => artifact.kind.toLowerCase()));
      const isValidatedDocument = document.status === "VALIDATED" || document.status === "CREDITED";
      return isValidatedDocument && (!artifactKinds.has("pdf") || !artifactKinds.has("xml"));
    });
    for (const document of fiscalDocuments) {
      if (!documentsAwaitingArtifacts.some((candidate) => candidate.id === document.id)) {
        artifactPollingAttemptsRef.current.delete(document.id);
      }
    }
    const canRefreshArtifacts = documentsAwaitingArtifacts.some(
      (document) => (artifactPollingAttemptsRef.current.get(document.id) ?? 0) < 15,
    );
    if (!hasInFlightDocument && !canRefreshArtifacts) return;
    const interval = window.setInterval(() => {
      for (const document of documentsAwaitingArtifacts) {
        artifactPollingAttemptsRef.current.set(
          document.id,
          (artifactPollingAttemptsRef.current.get(document.id) ?? 0) + 1,
        );
      }
      void refreshFiscalDocuments().catch(() => undefined);
    }, canRefreshArtifacts ? 2_000 : 10_000);
    return () => window.clearInterval(interval);
  }, [electronicInvoicingEnabled, fiscalDocuments, refreshFiscalDocuments]);

  useEffect(() => {
    const saleId = searchParams.get("saleId");
    if (!saleId) {
      handledDeepLinkRef.current = null;
      return;
    }
    if (loading || handledDeepLinkRef.current === saleId) return;
    handledDeepLinkRef.current = saleId;
    const requestId = ++deepLinkRequestRef.current;

    if (highlightTimerRef.current) {
      clearTimeout(highlightTimerRef.current);
      highlightTimerRef.current = null;
    }
    setHighlightedSaleId(null);
    setPendingDeepLinkSaleId(null);
    setDetailsSale(null);

    void getSale(saleId)
      .then((order) => {
        if (deepLinkRequestRef.current !== requestId) return;
        const sale = mapOrderToSale(order);
        const createdAt = new Date(sale.createdAt);
        if (Number.isNaN(createdAt.getTime())) {
          throw new Error("INVALID_SALE_DATE");
        }
        setSales((current) =>
          current.some((item) => item.id === sale.id)
            ? current
            : [sale, ...current],
        );
        setQ("");
        setFilterStatus("ALL");
        setSelectedDate(createdAt);
        setFilterYear(createdAt.getFullYear());
        setFilterMonth(createdAt.getMonth() + 1);
        setViewMode("DAILY");
        setDateBasis("REGISTRO");
        setPendingDeepLinkSaleId(sale.id);
      })
      .catch(() => {
        if (deepLinkRequestRef.current !== requestId) return;
        setPendingDeepLinkSaleId(null);
        setHighlightedSaleId(null);
        setDetailsSale(null);
        toast("No se pudo abrir la venta solicitada.");
      })
      .finally(() => {
        if (deepLinkRequestRef.current !== requestId) return;
        const next = new URLSearchParams(searchParams.toString());
        next.delete("saleId");
        router.replace(next.toString() ? `/venta?${next}` : "/venta", {
          scroll: false,
        });
      });
  }, [loading, router, searchParams]);

  // ── Ventas del período activo (MONTH o DAILY) ────────────────────────────
  const salesForPeriod = useMemo(() => {
    // Día de negocio (Bogotá) de la fecha de registro o del turno, según la vista elegida.
    if (viewMode === "MONTH") {
      const monthPrefix = `${filterYear}-${String(filterMonth).padStart(2, "0")}-`;
      return sales.filter((sale) => saleDayKey(sale, dateBasis)?.startsWith(monthPrefix));
    }
    const selectedKey = getCalendarBusinessDayKey(selectedDate);
    return sales.filter((sale) => saleDayKey(sale, dateBasis) === selectedKey);
  }, [sales, viewMode, filterYear, filterMonth, selectedDate, dateBasis]);

  // Alias para compatibilidad con el DayPickerCalendar (marcado de fechas)
  const salesForSelectedDate = salesForPeriod;

  const filterCounts = useMemo(() => ({
    pending: salesForSelectedDate.filter((s) => s.status === "PENDIENTE" || s.status === "PENDIENTE DE CIERRE").length,
    closed: salesForSelectedDate.filter(isRealizedSale).length,
    cancelled: salesForSelectedDate.filter((s) => s.status === "CANCELADO" && !isNoShow(s)).length,
    quotations: quotations.filter((q) => quotationView(q) === "OPEN").length,
  }), [salesForSelectedDate, quotations]);

  const filtered = useMemo(() => {
    let result = salesForSelectedDate;

    if (filterStatus !== "ALL") {
      result = result.filter((s) => {
        if (filterStatus === "PENDING") {
          return s.status === "PENDIENTE" || s.status === "PENDIENTE DE CIERRE";
        }
        if (filterStatus === "CLOSED") return isRealizedSale(s);
        if (filterStatus === "CONFIRMED") return s.reservationStatus === "CONFIRMED";
        if (filterStatus === "COMPLETED") return s.reservationStatus === "COMPLETED";
        if (filterStatus === "CANCELLED") {
          return s.status === "CANCELADO" && !isNoShow(s);
        }
        if (filterStatus === "NO_SHOW") return isNoShow(s);
        return true;
      });
    }

    if (fiscalFilterActive) {
      result = result.filter((sale) => {
        const invoice = invoicesByOrder.get(sale.id);
        if (!invoice) return false;
        if (fiscalStatusFilter === "PENDING") {
          return ["PENDING", "PROCESSING", "SUBMITTED_PENDING_DIAN"].includes(invoice.status);
        }
        if (fiscalStatusFilter === "VALIDATED") return invoice.status === "VALIDATED";
        if (fiscalStatusFilter === "ERROR") {
          return ["RETRYABLE_FAILURE", "REJECTED"].includes(invoice.status);
        }
        if (fiscalStatusFilter === "CREDITED") return invoice.status === "CREDITED";
        return true;
      });
    }

    const term = q.trim().toLowerCase();
    if (!term) return result;

    return result.filter((s) => {
      const invoice = invoicesByOrder.get(s.id);
      const customer = s.customerName?.toLowerCase() ?? "";
      const reference = invoice?.referenceCode?.toLowerCase() ?? "";
      const number = invoice?.factusNumber?.toLowerCase() ?? "";
      const cufe = invoice?.cufeOrCude?.toLowerCase() ?? "";
      const fiscalStatus = invoice?.status.toLowerCase() ?? "";

      if (searchCriterion === "CUSTOMER") return customer.includes(term);
      if (searchCriterion === "REFERENCE") return s.id.toLowerCase().includes(term) || reference.includes(term);
      if (searchCriterion === "INVOICE_NUMBER") return number.includes(term);
      if (searchCriterion === "CUFE") return cufe.includes(term);
      if (searchCriterion === "STATUS") {
        return fiscalStatus.includes(term) || s.status.toLowerCase().includes(term);
      }
      return (
        customer.includes(term) ||
        s.id.toLowerCase().includes(term) ||
        s.items.some((i) => i.name.toLowerCase().includes(term))
      );
    });
  }, [
    q,
    salesForSelectedDate,
    filterStatus,
    fiscalFilterActive,
    fiscalStatusFilter,
    invoicesByOrder,
    searchCriterion,
  ]);

  const registerSaleElement = useCallback(
    (saleId: string, element: HTMLDivElement | null) => {
      if (element) saleElementsRef.current.set(saleId, element);
      else saleElementsRef.current.delete(saleId);
    },
    [],
  );

  useEffect(() => {
    if (!pendingDeepLinkSaleId || loading) return;
    const sale = filtered.find((item) => item.id === pendingDeepLinkSaleId);
    const element = saleElementsRef.current.get(pendingDeepLinkSaleId);
    if (!sale || !element) return;

    if (highlightTimerRef.current) {
      clearTimeout(highlightTimerRef.current);
    }
    setDetailsSale(sale);
    setHighlightedSaleId(sale.id);

    const frame = requestAnimationFrame(() => {
      const bounds = element.getBoundingClientRect();
      const outsideViewport =
        bounds.top < 0 ||
        bounds.bottom >
        (window.innerHeight || document.documentElement.clientHeight);
      if (!outsideViewport) return;
      const reduceMotion = window.matchMedia(
        "(prefers-reduced-motion: reduce)",
      ).matches;
      element.scrollIntoView({
        block: "center",
        behavior: reduceMotion ? "auto" : "smooth",
      });
    });

    highlightTimerRef.current = setTimeout(() => {
      setHighlightedSaleId((current) =>
        current === sale.id ? null : current,
      );
      setPendingDeepLinkSaleId((current) =>
        current === sale.id ? null : current,
      );
      highlightTimerRef.current = null;
    }, 3_000);

    return () => cancelAnimationFrame(frame);
  }, [filtered, loading, pendingDeepLinkSaleId]);

  useEffect(
    () => () => {
      deepLinkRequestRef.current += 1;
      if (highlightTimerRef.current) {
        clearTimeout(highlightTimerRef.current);
      }
    },
    [],
  );

  const todayMetrics = useMemo(() => {
    return {
      total: salesForSelectedDate
        .filter(isRealizedSale)
        .reduce((acc, sale) => acc + (sale.total ?? 0), 0),
      // A policy 2 booking (confirmed, cancelled or no-show) is not a transaction until completed.
      transactions: salesForSelectedDate.filter(
        (sale) => sale.commercialPolicyVersion !== 2 || isRealizedSale(sale)
      ).length,
    };
  }, [salesForSelectedDate]);

  const saleDateKeys = useMemo(() => {
    const keys = new Set<string>();
    sales.forEach((sale) => {
      const key = saleDayKey(sale, dateBasis);
      if (key) keys.add(key);
    });
    return keys;
  }, [sales, dateBasis]);

  // ── hasDateFilter: visible en modo DAILY con día != hoy, o en modo MONTH ───────
  const hasDateFilter = viewMode === "MONTH" || !isSameCalendarDay(selectedDate, today);

  // ── Handler del selector de mes → activa modo MONTH ────────────────────
  const handleMonthSelect = (year: number, month: number) => {
    setFilterYear(year);
    setFilterMonth(month);
    setViewMode("MONTH");
    // Actualiza selectedDate para sincronizar el calendario visual
    setSelectedDate(new Date(year, month - 1, 1));
  };

  // ── Handler de las flechas del DayPicker → activa modo DAILY ───────────
  const handleDaySelect = (date: Date) => {
    setSelectedDate(date);
    setViewMode("DAILY");
    // Sincroniza el estado del popover con el mes del día elegido
    setFilterYear(date.getFullYear());
    setFilterMonth(date.getMonth() + 1);
  };

  useEffect(() => {
    if (!loading && sales.length > 0 && !initialScrollDone.current) {
      setTimeout(() => scrollToBottom(), 100);
      initialScrollDone.current = true;
    }
  }, [loading, sales.length, scrollToBottom]);

  useEffect(() => {
    if (!pendingSmoothScroll) return;

    const frame = requestAnimationFrame(() => {
      scrollToBottom("smooth");
      setPendingSmoothScroll(false);
    });

    return () => cancelAnimationFrame(frame);
  }, [sales.length, pendingSmoothScroll, scrollToBottom]);

  const businessName = typeof window !== "undefined" ? localStorage.getItem("businessName") || "Mi Negocio" : "Mi Negocio";

  // Las cotizaciones no cuentan como ventas: viven aparte y se muestran con el chip «Cotizaciones».
  const refreshQuotations = useCallback(async () => {
    try {
      const rows = await listQuotations();
      setQuotations(Array.isArray(rows) ? rows : []);
    } catch {
      toast.error("No se pudieron cargar las cotizaciones");
    }
  }, []);

  useEffect(() => {
    void refreshQuotations();
  }, [refreshQuotations]);

  const applyQuotation = (updated: Quotation) =>
    setQuotations((prev) => prev.map((x) => (x.id === updated.id ? updated : x)));

  const handleQuotationAction = async (quotation: Quotation, action: Exclude<QuotationAction, "send">) => {
    const prompt: Record<string, string> = {
      reject: "¿Marcar la cotización como rechazada? Ya no podrá aceptarse.",
      cancel: "¿Cancelar la cotización? Esta acción no se puede deshacer.",
    };
    if (prompt[action] && !window.confirm(prompt[action])) return;
    try {
      applyQuotation(await transitionQuotation(quotation.id, action));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "No se pudo actualizar la cotización");
      void refreshQuotations();
    }
  };

  const handleSendQuotation = async (quotation: Quotation) => {
    const url = quotationWhatsAppUrl(
      quotation,
      receiptBusiness?.name,
      `${window.location.origin}/cotizacion/${quotation.publicToken}`,
    );
    if (!url) {
      toast.error("El cliente no dejó número de WhatsApp");
      return;
    }
    window.open(url, "_blank");
    try {
      applyQuotation(await transitionQuotation(quotation.id, "send"));
    } catch {
      void refreshQuotations();
    }
  };

  const handleSendWhatsApp = (sale: Sale) => {
    if (!sale.customerWhatsapp) {
      alert("El cliente no tiene número de WhatsApp");
      return;
    }

    const baseMsg = formatSaleMessage({
      businessName,
      customerName: sale.customerName || "Cliente",
      type: sale.type,
      scheduledAt: sale.scheduledAt,
      items: sale.items,
    });

    const reservaLink =
      sale.type === "SERVICIO" && sale.id
        ? `\n\n📋 Consultá el detalle de tu turno aquí:\n${reservationLink(window.location.origin, sale.id, sale.reservationPublicToken)}`
        : "";

    const msg = baseMsg + reservaLink;

    const url = buildWhatsAppUrl(sale.customerWhatsapp, msg);

    window.open(url, "_blank");
  };

  const handleConfirmSale = useCallback(async (sale: Sale) => {
    const loadingId = "sale-confirm-loading";
    const successId = "sale-confirm-success";
    const errorId = "sale-confirm-error";

    try {
      setConfirmingSaleId(sale.id);
      setError(null);

      toast.dismiss(loadingId);
      toast.dismiss(successId);
      toast.dismiss(errorId);

      toast.loading("Confirmando venta e impuestos...", { id: loadingId });

      const buyerFiscalContext = sale.fiscalContext
        ? {
          ...sale.fiscalContext,
          buyerIsRegimenSimple: Boolean(sale.fiscalContext.buyerIsRegimenSimple),
        }
        : undefined;

      await confirmSale(
        sale.id,
        sale.sourceType,
        buyerFiscalContext as BuyerFiscalContext | undefined,
      );

      invalidateCache("home:sales");
      await Promise.all([
        loadOrders(),
        refreshFiscalDocuments().catch(() => []),
      ]);

      setDetailsSale(null);
      toast.dismiss(loadingId);
      toast.success("Venta confirmada con impuestos", {
        id: successId,
        duration: 2000,
      });
    } catch (err) {
      if (err instanceof AppApiError && err.status === 409) { await loadOrders(); setDetailsSale(null); setSelectedSale(null); }
      console.error(err);
      const message = getErrorMessage(err, "No se pudo finalizar la venta");
      setError(message);
      await loadOrders();

      toast.dismiss(loadingId);
      toast.error(message, {
        id: errorId,
        duration: 5000,
      });
    } finally {
      setConfirmingSaleId(null);
    }
  }, [loadOrders, refreshFiscalDocuments]);

  const handleSaveOptionalIngredients = useCallback(
    async (sale: Sale, orderItemId: string, excludedOptionalIngredientIds: string[]) => {
      await updateOrderItemOptionalIngredients(
        sale.id,
        orderItemId,
        excludedOptionalIngredientIds,
      );

      setSales((current) =>
        current.map((currentSale) =>
          currentSale.id === sale.id && currentSale.sourceType === sale.sourceType
            ? {
              ...currentSale,
              items: currentSale.items.map((item) =>
                item.orderItemId === orderItemId
                  ? { ...item, excludedOptionalIngredientIds }
                  : item,
              ),
            }
            : currentSale,
        ),
      );
      setDetailsSale((currentSale) =>
        currentSale?.id === sale.id && currentSale.sourceType === sale.sourceType
          ? {
            ...currentSale,
            items: currentSale.items.map((item) =>
              item.orderItemId === orderItemId
                ? { ...item, excludedOptionalIngredientIds }
                : item,
            ),
          }
          : currentSale,
      );
      invalidateCache("home:sales");
      await loadOrders();
    },
    [loadOrders],
  );

  const handleCreateSale = async (data: {
    customerName?: string;
    customerWhatsapp?: string;
    type: Sale["type"];
    status: "PENDIENTE" | "CERRADO";
    paymentMethod: "CASH" | "BANK_TRANSFER";
    scheduledAt?: string;
    durationMinutes?: number;
    buyerFiscalContext?: BuyerFiscalContext;
    items: { itemId: string; quantity: number }[];
  }) => {
    if (createInFlight.current) return;
    createInFlight.current = true;
    try {
      const payload = {
        ...data,
        origin: "MANUAL" as const,
      };
      // Every manual sale keeps one idempotency key per intent; only an ended scheduled service asks to confirm.
      const created = await saveManualService(manualServiceAttempt, payload, createSale, () => new Promise<boolean>(resolve => {
        showConfirmation(
          "¿Confirmás que el servicio se prestó?", "SÍ, FINALIZAR", () => resolve(true), "emerald", "VOLVER",
          "Se registrarán los movimientos de inventario y contabilidad correspondientes", () => resolve(false),
        );
      }));
      if (!created) return;

      // Policy 2 effects are posted only by explicit completion, including the atomic retrospective path.
      const isBooking = (created as { commercialPolicyVersion?: number | null }).commercialPolicyVersion === 2;
      if (data.status === "CERRADO" && !isBooking) {
        await confirmSale(created.id, created.sourceType, data.buyerFiscalContext);
      }

      toast.success(created.reservationStatus === "COMPLETED" ? "Atención pasada registrada y finalizada" : isBooking ? "Turno reservado. Registrá la venta con «Finalizar atención» cuando se preste el servicio." : "Venta registrada manualmente");
      invalidateCache("home:sales");
      invalidateCache("home:businessActivity");
      manualServiceAttempt.current = null;
      setIsCreateOpen(false);
      await Promise.all([
        loadOrders(),
        refreshFiscalDocuments().catch(() => []),
      ]).catch(() => toast.error("La venta se registró. Actualizá la lista para verla."));
      setPendingSmoothScroll(true);
    } catch (error: unknown) {
      console.error("Error creating sale:", error);
      toast.error(getSaleSaveErrorMessage(error));
      throw error;
    } finally {
      createInFlight.current = false;
    }
  };

  const handleDeleteSale = useCallback(async (sale: Sale) => {
    if (isDeletionBlockedByPostedInventory(sale)) {
      toast.error("Esta venta ya fue confirmada e impactó inventario. No puede eliminarse.");
      return;
    }

    showConfirmation(
      "¿Deseás eliminar esta venta?",
      "Eliminar",
      async () => {
        const loadingId = "sale-delete-loading";
        const successId = "sale-delete-success";
        const errorId = "sale-delete-error";

        try {
          setConfirmingSaleId(sale.id);

          toast.dismiss(loadingId);
          toast.dismiss(successId);
          toast.dismiss(errorId);

          toast.loading("Eliminando venta...", { id: loadingId });

          await deleteSale(sale.id, sale.sourceType);

          invalidateCache("home:sales");
          invalidateCache("home:businessActivity");

          await loadOrders();

          if (detailsSale?.id === sale.id) setDetailsSale(null);
          setSelectedSale(null);

          toast.dismiss(loadingId);

          toast.success("Venta eliminada", {
            id: successId,
            duration: 2000,
          });

          setTimeout(() => {
            toast.dismiss(successId);
          }, 2100);
        } catch (err) {
          if (err instanceof AppApiError && err.status === 409) { await loadOrders(); setDetailsSale(null); setSelectedSale(null); }
          console.error(err);

          toast.dismiss(loadingId);

          const isPostedInventoryDeletionError =
            err instanceof AppApiError &&
            err.status === 400 &&
            err.message.toLowerCase().includes("inventario impactado");
          const message = isPostedInventoryDeletionError
            ? "Esta venta ya fue confirmada e impactó inventario. No puede eliminarse."
            : getErrorMessage(err, "No se pudo eliminar la venta");

          toast.error(message, {
            id: errorId,
            duration: 3000,
          });

          setTimeout(() => {
            toast.dismiss(errorId);
          }, 3100);
        } finally {
          setConfirmingSaleId(null);
        }
      },
      "rose"
    );
  }, [detailsSale, loadOrders]);

  // Rescheduling is done from this same edit flow; backend grants edit and reschedule together.
  const handleOpenEdit = (sale: Sale) => {
    if (salesBlockedBySimpleRegime || !sale.allowedActions?.includes('edit')) return;
    setEditingSale(sale);
    setDetailsSale(null);
    setSelectedSale(null);
  };
  const handleOpenCompletion = (sale: Sale) => {
    // No new confirmation while any sale action is in flight.
    if (confirmingSaleId || !sale.allowedActions?.includes('complete')) return;
    showConfirmation(
      'Finalizar atención',
      'Sí, finalizar',
      // Clicking this button is the explicit "service provided" declaration (serviceProvided: true).
      async () => {
        const loadingId = 'reservation-complete-loading';
        try {
          setConfirmingSaleId(sale.id);
          toast.loading('Finalizando atención...', { id: loadingId });
          await completeReservation(sale.id);
          invalidateCache('home:sales');
          invalidateCache('home:businessActivity');
          await loadOrders();
          setDetailsSale(null);
          setSelectedSale(null);
          toast.dismiss(loadingId);
          toast.success('Atención finalizada');
        } catch (error) {
          // Never retried: refresh capabilities; a new attempt needs a new confirmation.
          await loadOrders();
          setDetailsSale(null);
          setSelectedSale(null);
          toast.dismiss(loadingId);
          toast.error(getErrorMessage(error, 'No se pudo finalizar la atención.'));
        } finally {
          setConfirmingSaleId(null);
        }
      },
      'emerald',
      'Volver',
      '¿Confirmás que el servicio se prestó? Se registrarán los movimientos de inventario y contabilidad correspondientes.'
    );
  };

  const handleCancelReservation = useCallback((sale: Sale) => {
    if (!sale.allowedActions?.includes("cancel")) return;
    showConfirmation(
      `¿Cancelar esta reserva? ${reservationCancelPrompt(sale)}`,
      "Sí, cancelar reserva",
      async () => {
        const loadingId = "reservation-cancel-loading";
        try {
          setConfirmingSaleId(sale.id);
          toast.loading("Cancelando reserva...", { id: loadingId });
          // ORDER cancels itself and its mirror in one transaction; the mirror id alone gets 409.
          await cancelSale(sale.id, sale.sourceType);
          invalidateCache("home:sales");
          invalidateCache("home:businessActivity");
          await loadOrders();
          setDetailsSale(null);
          setSelectedSale(null);
          toast.dismiss(loadingId);
          toast.success("Reserva cancelada. El horario quedó libre.", { duration: 2500 });
        } catch (err) {
          if (err instanceof AppApiError && err.status === 409) { await loadOrders(); setDetailsSale(null); setSelectedSale(null); }
          console.error(err);
          toast.dismiss(loadingId);
          // 4xx carry the backend's Spanish reason; 5xx/network errors are not user-readable.
          const fallback = "No se pudo cancelar la reserva. Intentá nuevamente.";
          toast.error(
            err instanceof AppApiError && err.status < 500 ? getErrorMessage(err, fallback) : fallback,
            { duration: 5000 }
          );
        } finally {
          setConfirmingSaleId(null);
        }
      },
      "rose",
      // "Cancelar" next to "Cancelar reserva" read as the confirm button and silently dismissed.
      "Volver"
    );
  }, [loadOrders]);

  const handleNoShow = useCallback((sale: Sale) => {
    if (!sale.allowedActions?.includes("noShow")) return;
    showConfirmation(
      "¿Registrar que el cliente no asistió? La reserva quedará como «No asistió», sin venta ni movimientos de inventario.",
      "Sí, no asistió",
      async () => {
        const loadingId = "reservation-no-show-loading";
        try {
          setConfirmingSaleId(sale.id);
          toast.loading("Registrando ausencia...", { id: loadingId });
          await markReservationNoShow(sale.id);
          invalidateCache("home:sales");
          invalidateCache("home:businessActivity");
          await loadOrders();
          setDetailsSale(null);
          setSelectedSale(null);
          toast.dismiss(loadingId);
          toast.success("Ausencia registrada. El horario quedó libre.", { duration: 2500 });
        } catch (err) {
          // Never retried automatically: refresh capabilities and let the user decide again.
          await loadOrders();
          setDetailsSale(null);
          setSelectedSale(null);
          toast.dismiss(loadingId);
          const fallback = "No se pudo registrar la ausencia. Intentá nuevamente.";
          toast.error(
            err instanceof AppApiError && err.status < 500 ? getErrorMessage(err, fallback) : fallback,
            { duration: 5000 }
          );
        } finally {
          setConfirmingSaleId(null);
        }
      },
      "rose",
      "Volver"
    );
  }, [loadOrders]);

  const handleSaveEditedSale = async (updated: Sale) => {
    const loadingId = "sale-edit-loading";
    const successId = "sale-edit-success";
    const errorId = "sale-edit-error";

    try {
      setConfirmingSaleId(updated.id);
      setError(null);

      toast.dismiss(loadingId);
      toast.dismiss(successId);
      toast.dismiss(errorId);

      toast.loading("Guardando cambios...", { id: loadingId });

      const dto = {
        customerName: updated.customerName ?? undefined,
        customerWhatsapp: updated.customerWhatsapp ?? undefined,
        paymentMethod: updated.paymentMethod,
        ...(updated.scheduledAt ? { scheduledAt: updated.scheduledAt } : {}),
        buyerFiscalContext: updated.fiscalContext ?? undefined,
        items: updated.items
          .filter((it) => it.itemId)
          .map((it) => ({
            itemId: it.itemId!,
            quantity: it.qty,
            optionSelections: it.optionSelections,
            excludedOptionalIngredientIds: it.excludedOptionalIngredientIds,
          })),
      };

      await updateSale(updated.id, dto, updated.sourceType);

      invalidateCache("home:sales");
      await loadOrders();

      setEditingSale(null);
      if (detailsSale?.id === updated.id) {
        setDetailsSale(null);
      }

      toast.dismiss(loadingId);

      toast.success("Venta actualizada", {
        id: successId,
        duration: 2000,
      });

      setTimeout(() => {
        toast.dismiss(successId);
      }, 2100);
    } catch (err) {
      if (err instanceof AppApiError && err.status === 409) { await loadOrders(); setDetailsSale(null); setSelectedSale(null); }
      console.error(err);
      const message = getSaleSaveErrorMessage(err);
      setError(message);

      toast.dismiss(loadingId);

      toast.error(message, {
        id: errorId,
        duration: 3000,
      });

      setTimeout(() => {
        toast.dismiss(errorId);
      }, 3100);
    } finally {
      setConfirmingSaleId(null);
    }
  };

  const handleOpenReceipt = useCallback((sale: Sale, document?: FiscalDocument | null) => {
    const invoice = document ?? invoicesByOrder.get(sale.id) ?? null;
    setReceiptFiscalDocument(invoice?.status === "VALIDATED" || invoice?.status === "CREDITED" ? invoice : null);
    setReceiptSale(sale);
  }, [invoicesByOrder]);

  const handleFiscalDispatch = useCallback(async (document: FiscalDocument) => {
    const toastId = `fiscal-dispatch-${document.id}`;
    toast.loading("Procesando factura…", { id: toastId });
    try {
      const result = await dispatchFiscalDocument(document.id);
      await refreshFiscalDocuments();
      toast.success(result.status === "VALIDATED" ? "Factura validada por DIAN" : "Factura enviada", { id: toastId });
    } catch (err) {
      toast.error(getErrorMessage(err, "No fue posible procesar la factura"), { id: toastId });
      await refreshFiscalDocuments().catch(() => undefined);
    }
  }, [refreshFiscalDocuments]);

  const handleFiscalRetry = useCallback(async (document: FiscalDocument) => {
    const toastId = `fiscal-retry-${document.id}`;
    toast.loading("Reintentando factura…", { id: toastId });
    try {
      const result = await retryFiscalDocument(document.id);
      await refreshFiscalDocuments();
      toast.success(result.status === "VALIDATED" ? "Factura validada por DIAN" : "Factura enviada", { id: toastId });
    } catch (err) {
      toast.error(getErrorMessage(err, "No fue posible procesar la factura"), { id: toastId });
      await refreshFiscalDocuments().catch(() => undefined);
    }
  }, [refreshFiscalDocuments]);

  const handleFiscalDownload = useCallback(async (document: FiscalDocument, kind: "pdf" | "xml") => {
    try {
      await downloadFiscalArtifact(document.id, kind);
    } catch (err) {
      toast.error(getErrorMessage(err, `No fue posible descargar el ${kind.toUpperCase()}`));
    }
  }, []);

  const completeAnnulment = useCallback(async (invoice: FiscalDocument) => {
    const toastId = `fiscal-reverse-${invoice.id}`;
    toast.loading("Completando anulación…", { id: toastId });
    try {
      await reverseSale(invoice.orderId, "Reversión posterior a nota crédito validada");
      await Promise.all([loadOrders(), refreshFiscalDocuments()]);
      toast.success("Venta anulada", { id: toastId });
    } catch (err) {
      toast.error(getErrorMessage(err, "No fue posible completar la anulación"), { id: toastId });
    }
  }, [loadOrders, refreshFiscalDocuments]);

  const handleCompleteAnnulment = useCallback((invoice: FiscalDocument) => {
    showConfirmation(
      "La nota crédito está validada. ¿Deseás completar la anulación local?",
      "Completar",
      () => { void completeAnnulment(invoice); },
      "rose",
    );
  }, [completeAnnulment]);

  const handleFiscalAnnul = useCallback((invoice: FiscalDocument) => {
    showConfirmation(
      "Se emitirá una nota crédito antes de anular la venta.",
      "Continuar",
      () => {
        void (async () => {
          const toastId = `credit-note-${invoice.id}`;
          toast.loading("Enviando nota crédito…", { id: toastId });
          try {
            const created = await requestCreditNote(invoice.id);
            toast.success("Nota crédito enviada", { id: toastId });

            for (let elapsed = 0; elapsed <= 60_000; elapsed += 2_000) {
              const documents = await refreshFiscalDocuments();
              const note = documents.find((item) => item.id === created.id);
              if (note?.status === "VALIDATED") {
                await completeAnnulment(invoice);
                return;
              }
              if (note?.status === "REJECTED" || note?.status === "RETRYABLE_FAILURE") {
                setFiscalDetail(note);
                toast.error("No fue posible procesar la nota crédito");
                return;
              }
              if (elapsed < 60_000) await new Promise((resolve) => setTimeout(resolve, 2_000));
            }
            toast("Nota crédito en proceso");
          } catch (err) {
            toast.error(getErrorMessage(err, "No fue posible crear la nota crédito"), { id: toastId });
            await refreshFiscalDocuments().catch(() => undefined);
          }
        })();
      },
      "rose",
    );
  }, [completeAnnulment, refreshFiscalDocuments]);

  const handleStartElectronicInvoice = useCallback((sale: Sale) => {
    if (manualInvoiceBusyRef.current) return;
    setManualInvoiceSale(sale);
    setManualInvoiceStep(firstInvoiceConfirmationStep(sale));
  }, []);

  const handleGenerateElectronicInvoice = useCallback(async () => {
    if (!manualInvoiceSale || !canSubmitInvoiceStep(manualInvoiceStep) || manualInvoiceBusyRef.current) return;
    manualInvoiceBusyRef.current = true;
    setGeneratingInvoiceSaleId(manualInvoiceSale.id);
    setManualInvoiceStep("sending");
    try {
      const result = await generateElectronicInvoice(manualInvoiceSale.id);
      try { await refreshFiscalDocuments(); } catch {
        toast.error("Se creó el documento, pero no se pudo actualizar la lista. Volvé a cargar Ventas para consultar su estado.");
        setManualInvoiceSale(null);
        setManualInvoiceStep(null);
        return;
      }
      if (result.status === "VALIDATED") toast.success("Factura validada por DIAN");
      else if (result.status === "REJECTED" || result.status === "RETRYABLE_FAILURE" || result.status === "LOCAL_PERSISTENCE_FAILURE")
        toast.error("La venta sigue finalizada. Revisá el estado del documento fiscal.");
      else toast.success("Intención fiscal creada. Consultá el estado del documento.");
      setManualInvoiceSale(null);
      setManualInvoiceStep(null);
    } catch (error) {
      toast.error(getErrorMessage(error, "No fue posible generar la factura electrónica"));
      try {
        const documents = await refreshFiscalDocuments();
        if (documents.some((document) => document.type === "INVOICE" && document.orderId === manualInvoiceSale.id)) {
          setManualInvoiceSale(null);
          setManualInvoiceStep(null);
          return;
        }
      } catch {
        // The request may have created the document. Do not offer another click
        // until a successful document reload establishes the actual state.
        setManualInvoiceSale(null);
        setManualInvoiceStep(null);
        return;
      }
      setManualInvoiceStep("confirm");
    } finally {
      manualInvoiceBusyRef.current = false;
      setGeneratingInvoiceSaleId(null);
    }
  }, [manualInvoiceSale, manualInvoiceStep, refreshFiscalDocuments]);

  return (
    <div className="flex h-[100dvh] min-h-0 flex-col overflow-hidden bg-white">
      <div className="shrink-0">
        {selectedSale ? (
          <SelectionActionBar
            visible
            title="Venta seleccionada"
            onClose={() => setSelectedSale(null)}
            onView={() => {
              setDetailsSale(selectedSale);
              setSelectedSale(null);
            }}
            viewLabel="Ver detalles"
            onEdit={
              !salesBlockedBySimpleRegime &&
                selectedSale.allowedActions?.includes("edit")
                ? () => {
                  setEditingSale(selectedSale);
                  setSelectedSale(null);
                }
                : undefined
            }
            editLabel="Editar"
            onDelete={
              salesBlockedBySimpleRegime ||
              isDeletionBlockedByPostedInventory(selectedSale) ||
              // Active reservations are cancelled from the detail ("Cancelar reserva"), not deleted.
              canCancelReservation(selectedSale)
                ? undefined
                : () => handleDeleteSale(selectedSale)
            }
            deleteLabel="Eliminar"
          />
        ) : (
          <AppHeader
            title="Ventas"
            showBack
            rightContent={
              <div className="flex items-center gap-2">
                {/* Selector de mes */}
                <MonthPickerPopover
                  selectedYear={filterYear}
                  selectedMonth={filterMonth}
                  onSelect={handleMonthSelect}
                />
              </div>
            }
          />
        )}
      </div>
      {salesBlockedBySimpleRegime && (
        <div className="mx-4 mt-3 rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs font-medium leading-relaxed text-slate-600">
          Tu perfil fiscal conserva la responsabilidad 47 — Régimen Simple. Este régimen no está disponible en esta versión y las ventas nuevas están bloqueadas para este perfil. La responsabilidad debe ser corregida mediante un proceso administrativo controlado o el módulo debe habilitarse nuevamente.
        </div>
      )}

      <main className="min-h-0 flex-1 overflow-hidden relative">
        <div className="h-full overflow-y-auto w-full pb-24">
          {loading && (
            <div className="p-6 text-center text-gray-400">
              Cargando ventas...
            </div>
          )}

          {error && (
            <div className="p-6 text-center text-red-500">
              {error}
            </div>
          )}

          {!loading && !error && (
            <section className="mx-auto w-full max-w-md px-3 pt-4 sm:max-w-3xl sm:px-4">
              <div className="grid grid-cols-2 gap-3 mb-6">
                <div
                  className="relative overflow-hidden p-5 rounded-[24px] flex flex-col items-start shadow-sm text-white"
                  style={{
                    background: "#121A28",
                    backgroundImage: "linear-gradient(135deg, rgba(18, 26, 40, 1) 0%, rgba(106, 14, 47, 1) 50%, rgba(200, 2, 55, 1) 100%)"
                  }}
                >
                  <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_1px_1px,rgba(255,255,255,0.08)_1px,transparent_0)] bg-[size:18px_18px] opacity-35" />
                  <div className="relative z-10 flex flex-col items-start w-full">
                    <div className="p-2.5 bg-white/10 rounded-xl mb-4 border border-white/10">
                      <LineChart className="h-5 w-5" color="#ffffff" strokeWidth={2.5} />
                    </div>
                    <span className="text-[10px] font-semibold text-white/80 uppercase tracking-wider mb-2">
                      Total ventas
                    </span>
                    <span className="text-xl font-normal text-white tabular-nums">
                      ${formatDisplayMoney(todayMetrics.total)}
                    </span>
                  </div>
                </div>

                <div
                  className="relative overflow-hidden p-5 rounded-[24px] flex flex-col items-start shadow-sm text-white"
                  style={{
                    background: "#121A28",
                    backgroundImage: "linear-gradient(135deg, rgba(18, 26, 40, 1) 0%, rgba(106, 14, 47, 1) 50%, rgba(200, 2, 55, 1) 100%)"
                  }}
                >
                  <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_1px_1px,rgba(255,255,255,0.08)_1px,transparent_0)] bg-[size:18px_18px] opacity-35" />
                  <div className="relative z-10 flex flex-col items-start w-full">
                    <div className="p-2.5 bg-white/10 rounded-xl mb-4 border border-white/10">
                      <ClipboardCheck className="h-5 w-5" color="#ffffff" strokeWidth={2.5} />
                    </div>
                    <span className="text-[10px] font-semibold text-white/80 uppercase tracking-wider mb-2">
                      Transacciones
                    </span>
                    <span className="text-xl font-normal text-white">
                      {todayMetrics.transactions} realizadas
                    </span>
                  </div>
                </div>
              </div>

              <div className="mb-6 rounded-2xl border border-slate-200 bg-white px-5 py-5 shadow-sm">
                <div role="group" aria-label="Fecha usada en el calendario" className="mb-4 grid grid-cols-2 gap-1 rounded-full bg-slate-100 p-1">
                  {([
                    ["REGISTRO", "Fecha de registro"],
                    ["TURNO", "Fecha del turno"],
                  ] as const).map(([basis, label]) => (
                    <button
                      key={basis}
                      type="button"
                      aria-pressed={dateBasis === basis}
                      onClick={() => setDateBasis(basis)}
                      className={`h-8 rounded-full text-[11px] font-semibold uppercase tracking-wider transition-colors ${dateBasis === basis ? "bg-white text-[#0B3F64] shadow-sm" : "text-slate-500 hover:text-slate-700"}`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <DayPickerCalendar
                  selectedDate={selectedDate}
                  onSelectDate={handleDaySelect}
                  markedDateKeys={saleDateKeys}
                  id="sales-calendar"
                />
                {hasDateFilter && (
                  <div className="mt-3 flex justify-end">
                    <button
                      type="button"
                      onClick={() => {
                        const now = new Date();
                        setSelectedDate(now);
                        setViewMode("DAILY");
                        setFilterYear(now.getFullYear());
                        setFilterMonth(now.getMonth() + 1);
                      }}
                      className="rounded-full bg-[#E6EFF5] px-4 py-1.5 text-[11px] font-bold uppercase tracking-wider text-[#0B3F64] hover:bg-[#E6EFF5]/80 transition-colors shadow-sm"
                    >
                      Limpiar
                    </button>
                  </div>
                )}
              </div>
            </section>
          )}

          {!loading && !error && filterStatus === "QUOTATIONS" && (
            quotations.length === 0 ? (
              <div className="mx-auto w-full max-w-md px-3 py-4 sm:max-w-3xl sm:px-4">
                <EmptyStateCard
                  icon={ShoppingBag}
                  title="Aún no hay cotizaciones"
                  description="Aquí aparecerán las cotizaciones que tus clientes soliciten desde la tienda."
                />
              </div>
            ) : (
              <QuotationList
                quotations={quotations}
                onView={setQuotationDoc}
                onSend={handleSendQuotation}
                onAction={handleQuotationAction}
              />
            )
          )}

          {!loading && !error && filterStatus !== "QUOTATIONS" && filtered.length === 0 && (
            <div className="mx-auto w-full max-w-md px-3 py-4 sm:max-w-3xl sm:px-4">
              <EmptyStateCard
                icon={ShoppingBag}
                title={filterStatus !== "ALL" ? "Sin ventas en este estado" : "Aún no hay ventas"}
                description={
                  filterStatus !== "ALL"
                    ? "No se encontraron ventas registradas con el filtro seleccionado."
                    : "Registrá tu primera venta enviando los productos desde la barra de chat."
                }
                actionLabel={filterStatus === "ALL" ? "Nueva venta" : undefined}
                actionIcon={Plus}
                onAction={filterStatus === "ALL" && !salesBlockedBySimpleRegime ? () => setIsCreateOpen(true) : undefined}
              />
            </div>
          )}

          {!loading && !error && filterStatus !== "QUOTATIONS" && filtered.length > 0 && (
            <SalesList
              sales={filtered}
              onComplete={handleOpenCompletion}
              onCancelReservation={handleCancelReservation}
              onNoShow={handleNoShow}
              onEdit={salesBlockedBySimpleRegime ? undefined : handleOpenEdit}
              onDelete={salesBlockedBySimpleRegime ? undefined : handleDeleteSale}
              selectedId={selectedSale?.id}
              highlightedId={highlightedSaleId}
              targetId={pendingDeepLinkSaleId}
              onSaleElement={registerSaleElement}
              onSelect={(sale) => setSelectedSale(prev => prev?.id === sale.id ? null : sale)}
              onDetails={(sale) => setDetailsSale(sale)}
              onReceipt={(sale) => handleOpenReceipt(sale)}
              onSendWhatsApp={handleSendWhatsApp}
              taxSettingsEnabled={taxSettingsEnabled}
              invoicesByOrder={invoicesByOrder}
              creditNotesByInvoice={creditNotesByInvoice}
              onFiscalView={setFiscalDetail}
              onFiscalReceipt={(sale, document) => handleOpenReceipt(sale, document)}
              onFiscalDownload={handleFiscalDownload}
              onFiscalDispatch={handleFiscalDispatch}
              onFiscalRetry={handleFiscalRetry}
              onFiscalAnnul={handleFiscalAnnul}
              onCompleteAnnulment={handleCompleteAnnulment}
              invoiceCapability={{
                documentsLoaded: fiscalDocumentsStatus === "loaded",
                factusEnabled: factusConfiguration?.enabled === true,
                factusConfigured: factusConfiguration?.configured === true,
                taxSettingsEnabled,
                responsibility52: hasResponsibility52,
              }}
              generatingInvoiceSaleId={generatingInvoiceSaleId}
              onGenerateElectronicInvoice={handleStartElectronicInvoice}
              onViewDocument={(sale, kind) => setDocumentView({ sale, kind })}
            />
          )}
          <div ref={bottomRef} className="h-px w-full" />
        </div>
      </main>

      {editingSale && !salesBlockedBySimpleRegime && (
        <SalesChatComposer
          mode="edit"
          sale={editingSale}
          expanded={true}
          onCancelComposer={() => setEditingSale(null)}
          onSave={handleSaveEditedSale}
          taxSettingsEnabled={taxSettingsEnabled}
        />
      )}

      <SaleDetailsModal
        open={!!detailsSale}
        sale={detailsSale}
        onClose={() => setDetailsSale(null)}
        onComplete={handleOpenCompletion}
        onConfirm={salesBlockedBySimpleRegime ? undefined : handleConfirmSale}
        onSaveOptionalIngredients={salesBlockedBySimpleRegime ? undefined : handleSaveOptionalIngredients}
        onCancel={
          salesBlockedBySimpleRegime ||
          (detailsSale != null && isDeletionBlockedByPostedInventory(detailsSale))
            ? undefined
            : handleDeleteSale
        }
        onCancelReservation={
          detailsSale != null && canCancelReservation(detailsSale)
            ? handleCancelReservation
            : undefined
        }
        onNoShow={handleNoShow}
        onEdit={salesBlockedBySimpleRegime ? undefined : handleOpenEdit}
        confirming={confirmingSaleId === detailsSale?.id}
        taxSettingsEnabled={taxSettingsEnabled}
      />

      <SaleReceiptModal
        open={!!receiptSale}
        sale={receiptSale}
        onClose={() => { setReceiptSale(null); setReceiptFiscalDocument(null); }}
        business={receiptBusiness}
        fiscalDocument={receiptFiscalDocument}
      />

      {documentView && (
        <SaleDocumentModal sale={documentView.sale} kind={documentView.kind} business={receiptBusiness} onClose={() => setDocumentView(null)} />
      )}

      {quotationDoc && (
        <QuotationDocumentModal quotation={quotationDoc} business={receiptBusiness} onClose={() => setQuotationDoc(null)} />
      )}

      <FiscalDocumentDetailModal document={fiscalDetail} onClose={() => setFiscalDetail(null)} />
      <ElectronicInvoiceConfirmModal
        sale={manualInvoiceSale}
        step={manualInvoiceStep}
        onCancel={() => { if (!manualInvoiceBusyRef.current) { setManualInvoiceSale(null); setManualInvoiceStep(cancelInvoiceConfirmation()); } }}
        onContinue={() => setManualInvoiceStep((step) => continueInvoiceConfirmation(step === "warning" ? step : "confirm"))}
        onGenerate={() => { void handleGenerateElectronicInvoice(); }}
      />

      <SalesFilterModal
        open={filterOpen}
        onClose={() => setFilterOpen(false)}
        status={filterStatus}
        onChange={setFilterStatus}
      />

      {!editingSale && (
        <SalesChatComposer
          expanded={salesBlockedBySimpleRegime ? false : isCreateOpen}
          onOpenComposer={() => {
            if (!salesBlockedBySimpleRegime) setIsCreateOpen(true);
          }}
          onCancelComposer={() => setIsCreateOpen(false)}
          searchValue={q}
          onSearchChange={setQ}
          filterStatus={filterStatus}
          onFilterStatusChange={setFilterStatus}
          filterCounts={filterCounts}
          onSave={salesBlockedBySimpleRegime ? async () => undefined : handleCreateSale}
          taxSettingsEnabled={taxSettingsEnabled}
          electronicInvoicingEnabled={electronicInvoicingEnabled}
          searchCriterion={searchCriterion}
          onSearchCriterionChange={setSearchCriterion}
          fiscalFilterActive={fiscalFilterActive}
          onFiscalFilterActiveChange={(active) => {
            setFiscalFilterActive(active);
            setFiscalStatusFilter("ALL");
            if (active) {
              setFilterStatus("ALL");
              setQ("");
              setIncludeCancelledSales(true);
              void refreshFiscalDocuments().catch(() => toast.error("No se pudieron cargar los documentos fiscales"));
            } else {
              setIncludeCancelledSales(false);
            }
          }}
          fiscalStatusFilter={fiscalStatusFilter}
          onFiscalStatusFilterChange={setFiscalStatusFilter}
        />
      )}
    </div>
  );
}

export default function VentaPage() {
  return (
    <Suspense fallback={null}>
      <VentaPageContent />
    </Suspense>
  );
}
