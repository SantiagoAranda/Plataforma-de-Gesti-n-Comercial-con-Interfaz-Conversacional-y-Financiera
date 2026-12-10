"use client";
import { formatDuration } from "@/src/lib/formatters";
import { useEffect, useMemo, useState, useRef } from "react";
import { Building2, Check, ChevronDown, FileText, ShoppingBag, Trash2, Plus, User, X, Search, Send } from "lucide-react";
import { requiresItemAppointment } from "@/src/lib/itemAppointment";
import { cn } from "@/src/lib/utils";
import toast from "react-hot-toast";
import type { Sale } from "@/src/types/sales";
import PhoneSelector from "@/src/components/shared/PhoneSelector";
import ItemSelector from "@/src/components/shared/ItemSelector";
import { WhatsappComposer } from "@/src/components/shared/WhatsappComposer";
import ReservationSlotPicker from "@/src/components/reservations/ReservationSlotPicker";
import ProductOptionSelector, { type OptionSelection } from "@/src/components/shared/ProductOptionSelector";
import type { PublicItemOptionGroup } from "@/src/types/item";
import type { BuyerFiscalContext } from "@/src/lib/tax/api";
import type { FilterStatus } from "@/src/components/sales/SalesFilterModal";
import SaleTaxPanel, {
  buildBuyerFiscalContext,
  DEFAULT_SALE_FISCAL_FORM,
  normalizeBuyerFiscalExclusion,
  toggleBuyerFiscalFlag as toggleBuyerFiscalFlags,
  saleFiscalStateFromSale,
  type SaleFiscalFormState,
} from "@/src/components/sales/SaleTaxPanel";
import MunicipalitySelect from "@/src/components/shared/MunicipalitySelect";
import { api } from "@/src/lib/api";
import { isValidEmail } from "@/src/lib/email";
import { parseLocalDateTimeParts } from "@/src/lib/datetime";
import { serviceHasEnded } from "@/src/lib/sales/retrospectiveSale";
import { useTaxSettings } from "@/src/hooks/useTaxSettings";
import { useFeatureFlags } from "@/src/hooks/useFeatureFlags";
import {
  agendaPayloadForLine,
  buildLocalScheduledAt,
  requiresServiceAgenda,
  resolveAgendaLineType,
} from "@/src/lib/sales/serviceAgenda";

export type SalesSearchCriterion =
  | "GENERAL"
  | "CUSTOMER"
  | "REFERENCE"
  | "INVOICE_NUMBER"
  | "CUFE"
  | "STATUS";

export type FiscalSalesFilter =
  | "ALL"
  | "PENDING"
  | "VALIDATED"
  | "ERROR"
  | "CREDITED";


type EditableItem = {
  itemId: string;
  qty: number;
  name: string;
  price: number;
  itemType?: BusinessItem["type"] | null;
  saleConcept?: SaleFiscalFormState["saleConcept"] | null;
  durationMin?: number | null;
  optionSelections?: OptionSelection[];
  optionNames?: string[];
  key?: string;
  orderItemId?: string;
  excludedOptionalIngredientIds?: string[];
};

type BusinessItem = {
  requiresAppointment?: boolean;
  allowWalkIn?: boolean;
  id: string;
  name: string;
  price: number;
  type: "PRODUCT" | "SERVICE";
  inventoryMode?: "NONE" | "SIMPLE" | "RECIPE_BASED" | string | null;
  currentStock?: number | string | null;
  durationMinutes?: number | null;
  saleConcept?: SaleFiscalFormState["saleConcept"] | null;
  optionGroups?: PublicItemOptionGroup[];
};

type ApiBusinessItem = Omit<BusinessItem, "price"> & {
  price: number | string;
};

function formatMoney(n: number) {
  return (n ?? 0).toLocaleString("es-AR", {
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  });
}

function normalizeQty(type: Sale["type"], qty: number) {
  if (type === "SERVICIO") return 1;
  return Math.max(1, Math.floor(qty || 1));
}

function ItemThumbnail() {
  return (
    <div className="h-9 w-9 shrink-0 rounded-lg bg-neutral-100 flex items-center justify-center overflow-hidden border border-neutral-200">
      <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#a3a3a3" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
        <path d="m7.5 4.27 9 5.15" /><path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z" /><path d="m3.3 7 8.7 5 8.7-5" /><path d="M12 22V12" />
      </svg>
    </div>
  );
}

function panelInputClass() {
  return "h-11 w-full rounded-xl border border-slate-100 bg-slate-50 px-4 text-sm outline-none transition placeholder:text-slate-400 focus:border-emerald-400 focus:bg-white focus:ring-2 focus:ring-emerald-500/10 disabled:bg-slate-50 disabled:text-slate-500";
}

function segmentClass(active: boolean) {
  return active
    ? "border-white bg-white text-slate-950 shadow-sm"
    : "border-transparent text-slate-500 hover:text-slate-800";
}

function chipClass(active: boolean) {
  return active
    ? "border-emerald-600 bg-emerald-50 text-emerald-800"
    : "border-emerald-200 bg-white text-slate-700 hover:border-emerald-400";
}

const SALE_CONCEPT_PRIORITY: NonNullable<SaleFiscalFormState["saleConcept"]>[] = [
  "SERVICES",
  "HONORARIOS",
  "ARRENDAMIENTOS",
  "FOOD_BEVERAGES",
  "GOODS",
  "OTHER",
];

function fallbackConceptForType(type: BusinessItem["type"]): SaleFiscalFormState["saleConcept"] {
  return type === "SERVICE" ? "SERVICES" : "GOODS";
}

function deriveSaleConceptFromItems(items: EditableItem[], saleType: Sale["type"]) {
  const concepts = items
    .map((item) => item.saleConcept)
    .filter(Boolean) as NonNullable<SaleFiscalFormState["saleConcept"]>[];
  if (concepts.length === 0) return saleType === "SERVICIO" ? "SERVICES" : "GOODS";
  return SALE_CONCEPT_PRIORITY.find((concept) => concepts.includes(concept)) ?? concepts[0];
}

// Keep retrospective duration editing implemented but unavailable in Nueva Venta.
const SHOW_RETROSPECTIVE_DURATION = false;

export default function SalesChatComposer({
  mode = "create",
  sale = null,
  expanded,
  onOpenComposer,
  onCancelComposer,
  searchValue = "",
  onSearchChange = () => { },
  onSave,
  taxSettingsEnabled: propEnabled,
  filterStatus = "ALL",
  onFilterStatusChange,
  filterCounts,
  electronicInvoicingEnabled = false,
  searchCriterion = "GENERAL",
  onSearchCriterionChange,
  fiscalFilterActive = false,
  onFiscalFilterActiveChange,
  fiscalStatusFilter = "ALL",
  onFiscalStatusFilterChange,
  onConfirmSale,
}: {
  /** Solo en modo «readonly»: si se pasa, tocar «Confirmado» confirma la venta pendiente. */
  onConfirmSale?: () => void;
  mode?: "create" | "edit" | "readonly";
  sale?: Sale | null;
  expanded: boolean;
  onOpenComposer?: () => void;
  onCancelComposer: () => void;
  searchValue?: string;
  onSearchChange?: (val: string) => void;
  onSave: (data: any) => Promise<void> | void;
  taxSettingsEnabled?: boolean;
  filterStatus?: FilterStatus;
  onFilterStatusChange?: (status: FilterStatus) => void;
  /** Cantidad por chip (ventas del período y cotizaciones vigentes). */
  filterCounts?: { pending: number; closed: number; cancelled: number; quotations: number };
  electronicInvoicingEnabled?: boolean;
  searchCriterion?: SalesSearchCriterion;
  onSearchCriterionChange?: (criterion: SalesSearchCriterion) => void;
  fiscalFilterActive?: boolean;
  onFiscalFilterActiveChange?: (active: boolean) => void;
  fiscalStatusFilter?: FiscalSalesFilter;
  onFiscalStatusFilterChange?: (filter: FiscalSalesFilter) => void;
}) {
  const { taxSettingsEnabled: hookEnabled } = useTaxSettings();
  const { simpleRegimeSalesEnabled } = useFeatureFlags();
  const taxSettingsEnabled = propEnabled ?? hookEnabled;
  const [fiscalForm, setFiscalForm] = useState<SaleFiscalFormState>(DEFAULT_SALE_FISCAL_FORM);
  const [taxPreview, setTaxPreview] = useState<any>(null);
  const [countryCode, setCountryCode] = useState("57");
  const [phoneNumber, setPhoneNumber] = useState("");
  const [type, setType] = useState<Sale["type"]>("PRODUCTO");
  const [status, setStatus] = useState<"PENDIENTE" | "CERRADO">("PENDIENTE");
  const [paymentMethod, setPaymentMethod] = useState<Sale["paymentMethod"]>("CASH");
  const [items, setItems] = useState<EditableItem[]>([]);
  const [businessItems, setBusinessItems] = useState<BusinessItem[]>([]);
  const [newItem, setNewItem] = useState<{ itemId: string, qty: number | "" }>({ itemId: "", qty: 1 });
  const [scheduledDate, setScheduledDate] = useState<string | null>(null);
  const [selectedStartMinute, setSelectedStartMinute] = useState<number | null>(null);
  const [manualDuration, setManualDuration] = useState("60");
  const [historicalDuration, setHistoricalDuration] = useState<number | null>(null);
  const [clockNow, setClockNow] = useState(() => Date.now());
  useEffect(() => {
    if (!expanded || mode !== "create") return;
    const timer = setInterval(() => setClockNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [expanded, mode]);
  const [formError, setFormError] = useState<string | null>(null);
  const [buyerEmailError, setBuyerEmailError] = useState<string | null>(null);
  const [isSearchCriterionOpen, setIsSearchCriterionOpen] = useState(false);
  const [customizing, setCustomizing] = useState<{
    item: BusinessItem;
    quantity: number;
    editIdx?: number;
    initialSelections?: OptionSelection[];
  } | null>(null);

  const [isSubmitting, setIsSubmitting] = useState(false);
  const isMounted = useRef(true);

  useEffect(() => {
    isMounted.current = true;
    return () => {
      isMounted.current = false;
    };
  }, []);

  const fetchItems = async () => {
    try {
      const data = await api<ApiBusinessItem[]>("/items?context=sales");
      const mapped: BusinessItem[] = (data || []).map((item) => ({
        ...item,
        price: Number(item.price),
      }));
      setBusinessItems(mapped);
    } catch (error) {
      console.error("Error fetching items:", error);
    }
  };

  useEffect(() => {
    fetchItems();
  }, []);

  useEffect(() => {
    if ((mode === "edit" || mode === "readonly") && sale && expanded) {
      setFiscalForm(saleFiscalStateFromSale(sale));

      const rawPhone = (sale.customerWhatsapp ?? "").replace(/\D/g, "");
      if (rawPhone.length > 10) {
        setCountryCode(rawPhone.slice(0, rawPhone.length - 10));
        setPhoneNumber(rawPhone.slice(-10));
      } else {
        setCountryCode("57");
        setPhoneNumber(rawPhone);
      }

      setType(sale.type);
      setStatus(sale.status === "CERRADO" ? "CERRADO" : "PENDIENTE");
      setPaymentMethod(sale.paymentMethod ?? "CASH");

      setItems(
        sale.items.map((it, idx) => ({
          itemId: it.itemId || "",
          qty: it.qty,
          name: it.name,
          price: it.unitPrice ?? (it.price / it.qty),
          itemType: null,
          saleConcept: sale.fiscalContext?.saleConcept ?? null,
          durationMin: it.durationMin,
          optionSelections: (it.options ?? [])
            .filter((option) => option.groupId && option.optionId && option.action)
            .map((option) => ({
              groupId: option.groupId!,
              optionId: option.optionId!,
              action: option.action!,
            })),
          optionNames: (it.options ?? []).map(
            (option) => `${option.groupTitle}: ${option.optionName}`
          ),
          excludedOptionalIngredientIds: it.excludedOptionalIngredientIds ?? [],
        }))
      );

      const parts = parseLocalDateTimeParts(sale.scheduledAt);
      if (parts) {
        setScheduledDate(parts.date);
        const [h, m] = parts.time.split(":").map(Number);
        if (!isNaN(h) && !isNaN(m)) {
          setSelectedStartMinute(h * 60 + m);
        }
      } else {
        setScheduledDate(null);
        setSelectedStartMinute(null);
      }
    } else if (mode === "create" && !expanded) {
      setFiscalForm(DEFAULT_SALE_FISCAL_FORM);
      setTaxPreview(null);
      setCountryCode("57");
      setPhoneNumber("");
      setType("PRODUCTO");
      setStatus("PENDIENTE");
      setPaymentMethod("CASH");
      setItems([]);
      setNewItem({ itemId: "", qty: 1 });
      setScheduledDate(null);
      setSelectedStartMinute(null);
      setManualDuration("60");
      setFormError(null);
      setBuyerEmailError(null);
      setIsSubmitting(false);
    }
  }, [expanded, sale?.id, mode]);

  const agendaItem = useMemo(() => {
    const first = items[0];
    if (!first) return undefined;
    return {
      ...first,
      itemType: resolveAgendaLineType(first, businessItems),
    };
  }, [items, businessItems]);
  // Existing orders are never turned into bookings by a catalog modality change.
  const requiresAgenda = mode === "edit" ? Boolean(sale?.scheduledAt) : requiresServiceAgenda(agendaItem, businessItems);
  const canReschedule = mode !== "edit" || Boolean(sale?.allowedActions?.includes("reschedule"));
  const selectedScheduledAt = buildLocalScheduledAt(scheduledDate, selectedStartMinute);
  const configuredDuration = mode === "create"
    ? businessItems.find(item => item.id === agendaItem?.itemId)?.durationMinutes ?? agendaItem?.durationMin
    : agendaItem?.durationMin;
  const effectiveDuration = (SHOW_RETROSPECTIVE_DURATION ? historicalDuration : null)
    ?? configuredDuration ?? Number(manualDuration);
  // F1.8: without walk-ins only future starts can be picked (the backend enforces it too).
  const walkInAllowed = businessItems.find(item => item.id === agendaItem?.itemId)?.allowWalkIn !== false;
  const isRetrospective = mode === "create" && requiresAgenda && serviceHasEnded(selectedScheduledAt, effectiveDuration, clockNow);
  useEffect(() => { setHistoricalDuration(null); }, [scheduledDate, selectedStartMinute, agendaItem?.itemId, expanded]);
  // A scheduled service is a booking (born CONFIRMED, sold on «Finalizar atención»): no sale status to pick.
  // Historical policy 1 sales keep their selector when edited.
  const isBookingForm = mode === "create" ? requiresAgenda : sale?.commercialPolicyVersion === 2;

  useEffect(() => {
    if (!requiresAgenda) {
      setScheduledDate(null);
      setSelectedStartMinute(null);
    }
  }, [requiresAgenda]);

  useEffect(() => {
    if (!newItem.itemId) return;
    const selectedBi = businessItems.find(i => i.id === newItem.itemId);
    if (!selectedBi) return;

    setFiscalForm(prev => ({
      ...prev,
      saleConcept: selectedBi.saleConcept ?? fallbackConceptForType(selectedBi.type)
    }));
  }, [newItem.itemId, businessItems]);

  useEffect(() => {
    if (items.length === 0) return;
    const derivedConcept = deriveSaleConceptFromItems(items, type);
    setFiscalForm(prev =>
      prev.saleConcept === derivedConcept ? prev : { ...prev, saleConcept: derivedConcept }
    );
  }, [items, type]);

  const total = useMemo(() => {
    return items.reduce((acc, it) => acc + (it.price * it.qty), 0);
  }, [items]);

  const totalToDisplay = useMemo(() => {
    if (taxPreview) {
      const chargedTotal = Number(taxPreview.vatTotal ?? 0) + Number(taxPreview.impoconsumoTotal ?? 0);
      return Number(taxPreview.subtotal ?? 0) + chargedTotal;
    }
    return total;
  }, [taxPreview, total]);

  const totalLabel = useMemo(() => {
    if (taxPreview && (Number(taxPreview.vatTotal ?? 0) > 0 || Number(taxPreview.impoconsumoTotal ?? 0) > 0)) {
      return "Total cobrado";
    }
    return "Subtotal";
  }, [taxPreview]);

  const responsibilities = [
    { key: "buyerType", label: "Jurídica" },
    { key: "buyerIsRetenedor", label: "Agente Retención" },
    { key: "buyerIsGranContribuyente", label: "Gran Contrib." },
    { key: "buyerIsAutorretenedor", label: "Autorretenedor" },
    { key: "buyerIsRegimenSimple", label: "Régimen Simple" },
    { key: "buyerRequiresElectronicInvoice", label: "Facturación Electrónica" },
  ] as const;

  const visibleResponsibilities = responsibilities.filter(
    ({ key }) =>
      key !== "buyerIsRetenedor" &&
      key !== "buyerRequiresElectronicInvoice" &&
      (simpleRegimeSalesEnabled || key !== "buyerIsRegimenSimple"),
  );

  const buyerFiscalContext = useMemo<BuyerFiscalContext>(
    () => ({
      ...buildBuyerFiscalContext(fiscalForm, taxSettingsEnabled),
      buyerIsRegimenSimple: Boolean(fiscalForm.buyerIsRegimenSimple),
    }),
    [fiscalForm, taxSettingsEnabled],
  );

  const updateFiscalForm = (updater: (prev: SaleFiscalFormState) => SaleFiscalFormState) => {
    setFiscalForm((prev) => {
      const next = updater(prev);
      return taxSettingsEnabled ? normalizeBuyerFiscalExclusion(next) : next;
    });
  };

  const toggleBuyerFiscalFlag = (key: (typeof visibleResponsibilities)[number]["key"], active: boolean) => {
    updateFiscalForm((prev) => {
      if (key === "buyerType") {
        return {
          ...prev,
          buyerType: active ? "NATURAL" : "JURIDICA",
          buyerDocumentType: active ? "CC" : "NIT",
          buyerIsIvaResponsable: !active,
          buyerIsRetenedor: active ? false : prev.buyerIsRetenedor,
          buyerIsGranContribuyente: active ? false : prev.buyerIsGranContribuyente,
          buyerIsAutorretenedor: active ? false : prev.buyerIsAutorretenedor,
          buyerIsRegimenSimple: active ? false : prev.buyerIsRegimenSimple,
          buyerRequiresElectronicInvoice: active ? false : prev.buyerRequiresElectronicInvoice,
        };
      }

      const nextActive = !active;
      const next = {
        ...prev,
        [key]: nextActive,
      };

      if (
        prev.buyerType === "JURIDICA" &&
        (key === "buyerIsAutorretenedor" || key === "buyerIsGranContribuyente")
      ) {
        const flags = toggleBuyerFiscalFlags(
          {
            isGranContribuyente: prev.buyerIsGranContribuyente,
            isAutorretenedor: prev.buyerIsAutorretenedor,
          },
          key === "buyerIsAutorretenedor" ? "AUTORRETENEDOR" : "GRAN",
        );
        next.buyerIsGranContribuyente = flags.isGranContribuyente;
        next.buyerIsAutorretenedor = flags.isAutorretenedor;
      }

      return next;
    });
  };

  const updateItemQty = (idx: number, qty: number) => {
    const current = items[idx];
    if (!current) return;
    const nextQty = normalizeQty(requiresAgenda ? "SERVICIO" : "PRODUCTO", qty);
    const businessItem = businessItems.find((item) => item.id === current.itemId);
    if (!requiresAgenda && businessItem?.inventoryMode === "SIMPLE") {
      const available = Number(businessItem.currentStock ?? 0);
      const otherQty = items.reduce(
        (acc, item, itemIdx) => acc + (itemIdx !== idx && item.itemId === current.itemId ? item.qty : 0),
        0
      );
      if (otherQty + nextQty > available) {
        toast.error(`Stock insuficiente para ${current.name}. Disponible: ${available}.`);
        return;
      }
    }
    setItems((prev) =>
      prev.map((it, i) => (i === idx ? { ...it, qty: nextQty } : it))
    );
  };

  const removeItem = (idx: number) => {
    setItems((prev) => {
      const next = prev.filter((_, i) => i !== idx);
      if (next.length === 0) {
        setType("PRODUCTO");
        setScheduledDate(null);
        setSelectedStartMinute(null);
        setManualDuration("60");
        setFormError(null);
      }
      return next;
    });
  };

  const handleAddItem = () => {
    const bi = businessItems.find(i => i.id === newItem.itemId);
    if (!bi) return;
    setFormError(null);

    if (requiresItemAppointment(bi) && items.length > 0) {
      setFormError("Para registrar servicios con turno, cargá la cita por separado.");
      return;
    }

    if (items.length === 0) {
      setType(bi.type === "SERVICE" ? "SERVICIO" : "PRODUCTO");
    } else if (requiresAgenda) {
      setFormError("Para registrar servicios con turno, cargá la cita por separado.");
      return;
    }

    const addedQty = newItem.qty === "" ? 1 : newItem.qty;
    if ((bi.optionGroups?.length ?? 0) > 0) {
      setCustomizing({ item: bi, quantity: addedQty });
      return;
    }
    const existingQty = items
      .filter((it) => it.itemId === bi.id)
      .reduce((acc, it) => acc + it.qty, 0);
    if (bi.inventoryMode === "SIMPLE") {
      const available = Number(bi.currentStock ?? 0);
      const required = existingQty + addedQty;
      if (available <= 0) {
        toast.error(`${bi.name} no tiene stock disponible.`);
        return;
      }
      if (required > available) {
        toast.error(`Stock insuficiente para ${bi.name}. Disponible: ${available}, requerido: ${required}.`);
        return;
      }
    }

    setItems((prev) => {
      const existingIdx = prev.findIndex((it) => it.itemId === bi.id);
      if (existingIdx > -1) {
        return prev.map((it, idx) =>
          idx === existingIdx ? { ...it, qty: it.qty + addedQty } : it
        );
      }
      return [
        ...prev,
        {
          itemId: bi.id,
          qty: addedQty,
          name: bi.name,
          price: bi.price,
          itemType: bi.type,
          saleConcept: bi.saleConcept ?? fallbackConceptForType(bi.type),
          durationMin: bi.durationMinutes,
        },
      ];
    });
    setNewItem({ itemId: "", qty: 1 });
  };

  const handleSave = async () => {
    if (isSubmitting) return;

    setFormError(null);
    const email = fiscalForm.buyerEmail.trim();
    if (email && !isValidEmail(email)) {
      setBuyerEmailError("Ingresá un correo electrónico válido.");
      return;
    }
    setBuyerEmailError(null);
    const cleanedName = fiscalForm.buyerName.trim();
    const rawPhone = phoneNumber.replace(/\D/g, "");
    const cleanedWhatsapp = rawPhone.length > 0 ? `${countryCode}${rawPhone}` : undefined;

    const cleanedItems = items
      .map((it) => ({
        itemId: it.itemId,
        quantity: normalizeQty(requiresAgenda ? "SERVICIO" : "PRODUCTO", it.qty),
        unitPrice: it.price,
        optionSelections: it.optionSelections,
      }));

    if (cleanedItems.length === 0) return;

    const serviceItem = agendaItem;
    const serviceDuration = mode === "create" ? effectiveDuration : serviceItem?.durationMin ?? Number(manualDuration || 0);
    const agendaPayload = agendaPayloadForLine({
      requiresAgenda,
      date: scheduledDate,
      startMinute: selectedStartMinute,
      durationMinutes: serviceDuration,
    });
    const scheduledAt = agendaPayload.scheduledAt;

    if (requiresAgenda && !scheduledAt) {
      setFormError("Elegí fecha y hora para registrar la cita.");
      return;
    }

    if (requiresAgenda && (!Number.isFinite(serviceDuration) || serviceDuration <= 0)) {
      setFormError("Ingresá una duración válida para la cita.");
      return;
    }

    setIsSubmitting(true);
    try {
      if (mode === "edit") {
        const updated: Sale = {
          ...sale!,
          customerName: cleanedName || "Consumidor final",
          customerWhatsapp: cleanedWhatsapp ?? null,
          type: items.some(it => resolveAgendaLineType(it, businessItems) === "SERVICE") ? "SERVICIO" : "PRODUCTO",
          status: status as any,
          paymentMethod: paymentMethod || "CASH",
          fiscalContext: buyerFiscalContext,
          items: items.map(item => ({
            orderItemId: item.orderItemId,
            itemId: item.itemId,
            qty: item.qty,
            name: item.name,
            unitPrice: item.price,
            price: item.price * item.qty,
            durationMin: item.durationMin,
            optionSelections: item.optionSelections,
            excludedOptionalIngredientIds: item.excludedOptionalIngredientIds ?? [],
          })),
          ...(requiresAgenda ? { scheduledAt } : {}),
        };
        await onSave(updated);
      } else {
        await onSave({
          customerName: cleanedName || undefined,
          customerWhatsapp: cleanedWhatsapp,
          type: items.some(it => resolveAgendaLineType(it, businessItems) === "SERVICE") ? "SERVICIO" : "PRODUCTO",
          status: isBookingForm ? "PENDIENTE" : status,
          paymentMethod: paymentMethod || "CASH",
          ...agendaPayload,
          buyerFiscalContext,
          items: cleanedItems,
        });
      }
    } catch (err) {
      console.error(err);
    } finally {
      if (isMounted.current && expanded) {
        setIsSubmitting(false);
      }
    }
  };

  const renderFormBody = () => {
    const isReadonly = mode === "readonly";
    const confirmFromReadonly = isReadonly && Boolean(onConfirmSale) && status === "PENDIENTE";
    return (
      <>
        {/* 1. Ítems de venta */}
        <div className="space-y-3">
          <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
            Ítems de venta
          </span>

          {!isReadonly && (
            <div className="space-y-2 w-full min-w-0">
              <div className="flex items-center gap-2 w-full min-w-0">
                <div className="flex-1 rounded-xl border border-slate-100 bg-slate-50 relative min-w-0">
                  <ItemSelector
                    value={newItem.itemId}
                    onChange={(val) => setNewItem(prev => ({ ...prev, itemId: val }))}
                    options={businessItems.filter(bi =>
                      items.length === 0 ? true : requiresAgenda
                        ? bi.id === agendaItem?.itemId
                        : !requiresServiceAgenda({ itemId: bi.id }, businessItems)
                    )}
                    placeholder={businessItems.length === 0 ? "Sin ítems disponibles." : "Buscar ítem..."}
                  />
                </div>
                <button
                  type="button"
                  onClick={handleAddItem}
                  disabled={!newItem.itemId}
                  className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[#0B3F64] text-white shadow-sm hover:bg-[#0B3F64]/90 transition active:scale-95 disabled:opacity-40 disabled:bg-neutral-200"
                  title="Agregar ítem"
                >
                  <Plus className="h-5 w-5" />
                </button>
              </div>

            </div>
          )}

          {formError && (
            <div className="rounded-xl border border-red-100 bg-red-50 px-3 py-2 text-xs font-semibold text-red-700">
              {formError}
            </div>
          )}

          <div className="space-y-2">
            {items.map((it, idx) => {
              const bi = businessItems.find((b) => b.id === it.itemId);
              let optionsDelta = 0;
              if (bi && bi.optionGroups && it.optionSelections?.length) {
                for (const sel of it.optionSelections) {
                  if (sel.action === "REMOVE") continue;
                  const group = bi.optionGroups.find((g) => g.id === sel.groupId);
                  const opt = group?.options?.find((o) => o.id === sel.optionId);
                  if (opt) optionsDelta += Number(opt.priceDelta ?? 0);
                }
              }
              const expectedCatalogPrice = bi ? bi.price + optionsDelta : null;
              const isDivergingPrice =
                !isReadonly &&
                mode === "edit" &&
                status !== "CERRADO" &&
                expectedCatalogPrice != null &&
                Math.abs(expectedCatalogPrice - it.price) > 0.01;

              return (
                <div key={idx} className="flex flex-col">
                  <div className="flex items-center gap-3 rounded-xl border border-slate-100 bg-slate-50/80 px-3 py-3">
                    <div className="flex-1 min-w-0">
                      <div className="font-medium text-slate-800 text-sm truncate">{it.name}</div>
                      <div className="flex items-center gap-1.5 text-[10px] font-normal text-slate-500 mt-0.5">
                        {it.qty} unidades x ${formatMoney(it.price)} = ${formatMoney(it.price * it.qty)}
                      </div>
                      {it.optionNames?.map((name) => (
                        <div key={name} className="text-[10px] text-slate-500">{name}</div>
                      ))}
                    </div>

                    {((bi?.optionGroups?.length ?? 0) > 0) && !isReadonly && (
                      <button
                        type="button"
                        onClick={() => {
                          if (bi) setCustomizing({
                            item: bi,
                            quantity: it.qty,
                            editIdx: idx,
                            initialSelections: it.optionSelections,
                          });
                        }}
                        className="text-xs font-semibold text-[#0B3F64] hover:text-[#0B3F64]/80 transition mr-2"
                      >
                        Editar
                      </button>
                    )}

                    {!isReadonly ? (
                      <div className="flex items-center gap-2 px-1 py-1">
                        <button
                          type="button"
                          onClick={() => updateItemQty(idx, it.qty - 1)}
                          className="flex w-4 justify-center text-sm font-medium text-slate-400 transition hover:text-slate-700"
                          aria-label={`Restar ${it.name}`}
                        >
                          -
                        </button>
                        <span className="w-5 text-center text-sm font-medium tabular-nums text-slate-800">{it.qty}</span>
                        <button
                          type="button"
                          onClick={() => updateItemQty(idx, it.qty + 1)}
                          className="flex w-4 justify-center text-sm font-medium text-slate-400 transition hover:text-slate-700"
                          aria-label={`Sumar ${it.name}`}
                        >
                          +
                        </button>
                      </div>
                    ) : (
                      <div className="text-right text-xs text-slate-500">
                        <div>Cant. {it.qty}</div>
                        <div className="mt-0.5 text-slate-700">${formatMoney(it.price * it.qty)}</div>
                      </div>
                    )}

                    {!isReadonly && (
                      <button onClick={() => removeItem(idx)} className="p-1.5 text-rose-300 hover:text-rose-500 transition">
                        <Trash2 size={14} />
                      </button>
                    )}
                  </div>

                  {isDivergingPrice && (
                    <div className="mt-1.5 rounded-xl border border-amber-200 bg-amber-50/90 p-2.5 text-xs text-amber-900 flex flex-col sm:flex-row sm:items-center justify-between gap-2 shadow-sm">
                      <span>
                        El precio actual del producto es <strong>${formatMoney(expectedCatalogPrice!)}</strong>, pero esta venta conserva el precio registrado de <strong>${formatMoney(it.price)}</strong>.
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setItems((current) =>
                            current.map((line, i) =>
                              i === idx ? { ...line, price: expectedCatalogPrice! } : line
                            )
                          );
                        }}
                        className="shrink-0 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-semibold text-[11px] px-2.5 py-1 transition active:scale-95"
                      >
                        Actualizar al precio actual
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
            {items.length === 0 && (
              <div className="text-center py-6 border border-dashed border-slate-200 bg-slate-50/50 rounded-2xl">
                <p className="text-[11px] font-medium text-slate-400 uppercase tracking-widest">Sin productos en la lista</p>
              </div>
            )}
          </div>
        </div>

        {/* 2. Agenda de citas si es servicio */}
        {requiresAgenda && agendaItem && canReschedule && (
          <div className="flex flex-col gap-3 p-4 rounded-2xl border border-emerald-50 bg-emerald-50/20">
            <div className="rounded-xl bg-white p-3 border border-emerald-100 shadow-sm">
              <span className="text-xs font-semibold text-emerald-700">
                Servicio seleccionado
              </span>
              <div className="mt-1 flex items-center justify-between gap-3">
                <span className="truncate text-sm font-semibold text-slate-800">
                  {agendaItem.name}
                </span>
                <span className="shrink-0 text-sm font-bold text-slate-800">
                  ${formatMoney(agendaItem.price)}
                </span>
              </div>
            </div>

            <ReservationSlotPicker
              itemId={agendaItem.itemId}
              mode="private"
              selectedDate={scheduledDate}
              selectedStartMinute={selectedStartMinute}
              disabled={isReadonly}
              availabilitySaleId={mode === "edit" ? sale?.id : undefined}
              manualSale={mode === "create" && walkInAllowed}
              durationMin={effectiveDuration || undefined}
              onChange={({ date, startMinute }) => {
                setScheduledDate(date);
                setSelectedStartMinute(startMinute);
              }}
            />

            {mode === "create" && !walkInAllowed && !isReadonly && (
              <p className="text-xs text-slate-500">Este servicio requiere reserva previa: solo se pueden elegir horarios futuros.</p>
            )}

            {SHOW_RETROSPECTIVE_DURATION && isRetrospective && (
              <label className="flex flex-col gap-1 text-xs text-slate-500">
                <span>Atención pasada · Duración real en minutos</span>
                <input aria-label="Duración real en minutos" type="number" min="1" max="1440" value={effectiveDuration}
                  onChange={e => {
                    const value = Number(e.target.value);
                    if (Number.isInteger(value) && value > 0 && selectedStartMinute != null && selectedStartMinute + value <= 1440 && serviceHasEnded(selectedScheduledAt, value)) {
                      setHistoricalDuration(value);
                      setFormError(null);
                    } else setFormError("La duración real debe corresponder a una atención ya terminada y finalizar dentro del mismo día.");
                  }}
                  className="h-11 rounded-xl border border-slate-200 bg-white px-4 text-sm font-semibold outline-none focus:border-emerald-500" />
              </label>
            )}
            {!isRetrospective && !isReadonly && !agendaItem.durationMin && (
              <div className="flex flex-col gap-1">
                <span className="text-[10px] font-medium text-slate-500 px-1">Duración en minutos</span>
                <input
                  type="number"
                  min="1"
                  disabled={isReadonly}
                  value={manualDuration}
                  onChange={(e) => setManualDuration(e.target.value)}
                  className="h-11 rounded-xl border border-slate-200 bg-white px-4 text-sm font-semibold outline-none focus:border-emerald-500 transition disabled:bg-slate-50 disabled:text-slate-500"
                />
              </div>
            )}
            {!isRetrospective && !isReadonly && items[0]?.durationMin && (
              <p className="px-1 text-[11px] font-semibold text-emerald-700">
                Duración: {formatDuration(items[0].durationMin)}
              </p>
            )}
          </div>
        )}

        {/* 3. Datos del cliente y contexto fiscal */}
        <div className="min-w-0 space-y-3 rounded-2xl border border-sky-200 bg-sky-50/60 p-3 sm:p-4">
          <div className="flex items-center gap-2 text-[10px] font-semibold uppercase tracking-wide text-[#0B3F64]">
            <FileText className="h-4 w-4 text-[#0B3F64]" />
            {fiscalForm.buyerType === "JURIDICA" ? "Datos del comprador" : "Facturación Electrónica"}
          </div>

          <input
            value={fiscalForm.buyerName}
            disabled={isReadonly}
            onChange={(e) => setFiscalForm(prev => ({ ...prev, buyerName: e.target.value }))}
            placeholder={fiscalForm.buyerType === "JURIDICA" ? "Razón social" : "Nombre del cliente"}
            className={panelInputClass()}
          />

          <PhoneSelector
            countryCode={countryCode}
            onCountryCodeChange={setCountryCode}
            phoneNumber={phoneNumber}
            onPhoneNumberChange={setPhoneNumber}
            disabled={isReadonly}
          />

          {taxSettingsEnabled && (
            <>
              <div className="grid h-10 grid-cols-2 rounded-xl bg-slate-100 p-1">
                <button
                  type="button"
                  disabled={isReadonly}
                  onClick={() => {
                    setFiscalForm(prev => ({
                      ...prev,
                      buyerType: "NATURAL" as const,
                      buyerDocumentType: "CC" as const,
                      buyerIsIvaResponsable: false,
                      buyerIsRetenedor: false,
                      buyerIsGranContribuyente: false,
                      buyerIsAutorretenedor: false,
                      buyerIsRegimenSimple: false,
                      buyerRequiresElectronicInvoice: false,
                    }));
                  }}
                  className={`flex h-8 items-center justify-center gap-2 rounded-lg border text-xs font-bold transition ${segmentClass(fiscalForm.buyerType === "NATURAL")}`}
                >
                  <User className="h-3.5 w-3.5" />
                  Persona
                </button>
                <button
                  type="button"
                  disabled={isReadonly}
                  onClick={() => {
                    setFiscalForm(prev => ({
                      ...prev,
                      buyerType: "JURIDICA" as const,
                      buyerDocumentType: "NIT" as const,
                      buyerIsIvaResponsable: true,
                      buyerIsRetenedor: false,
                      buyerRequiresElectronicInvoice: false,
                    }));
                  }}
                  className={`flex h-8 items-center justify-center gap-2 rounded-lg border text-xs font-bold transition ${segmentClass(fiscalForm.buyerType === "JURIDICA")}`}
                >
                  <Building2 className="h-3.5 w-3.5" />
                  Empresa
                </button>
              </div>

              <div className="grid w-full min-w-0 grid-cols-1 gap-2 sm:grid-cols-2">
                <div className="min-w-0">
                  <input
                    value={fiscalForm.buyerDocumentNumber}
                    disabled={isReadonly}
                    onChange={(e) => setFiscalForm(prev => ({ ...prev, buyerDocumentNumber: e.target.value }))}
                    placeholder={fiscalForm.buyerType === "JURIDICA" ? "NIT" : "Cédula"}
                    className="h-11 w-full rounded-xl border border-sky-200 bg-white px-3 text-sm outline-none focus:border-[#0B3F64] focus:ring-2 focus:ring-[#0B3F64]/10 placeholder:text-slate-400 transition disabled:bg-slate-50 disabled:text-slate-500"
                  />
                </div>
                <div className="min-w-0">
                  <input
                    type="email"
                    value={fiscalForm.buyerEmail}
                    disabled={isReadonly}
                    onChange={(e) => {
                      setFiscalForm(prev => ({ ...prev, buyerEmail: e.target.value }));
                      setBuyerEmailError(null);
                    }}
                    placeholder="Correo"
                    aria-invalid={Boolean(buyerEmailError)}
                    aria-describedby={buyerEmailError ? "buyer-email-error" : undefined}
                    className={cn(
                      "h-11 w-full rounded-xl border px-3 text-sm outline-none focus:ring-2 placeholder:text-slate-400 transition disabled:bg-slate-50 disabled:text-slate-500",
                      buyerEmailError
                        ? "border-red-300 bg-red-50 focus:border-red-400 focus:ring-red-500/10"
                        : "border-sky-200 bg-white focus:border-[#0B3F64] focus:ring-[#0B3F64]/10"
                    )}
                  />
                  {buyerEmailError && (
                    <p id="buyer-email-error" className="mt-1 text-xs font-medium text-red-600">
                      {buyerEmailError}
                    </p>
                  )}
                </div>
              </div>

              {fiscalForm.buyerType === "JURIDICA" && (
                <>
                  <div className="grid grid-cols-2 gap-2">
                    {visibleResponsibilities.map(({ key, label }) => {
                      const granContribuyenteDisabled =
                        key === "buyerIsGranContribuyente" &&
                        fiscalForm.buyerType === "JURIDICA" &&
                        fiscalForm.buyerIsAutorretenedor;
                      const autorretenedorDisabled =
                        key === "buyerIsAutorretenedor" &&
                        fiscalForm.buyerType === "JURIDICA" &&
                        fiscalForm.buyerIsGranContribuyente;
                      const disabled = granContribuyenteDisabled || autorretenedorDisabled;
                      const active =
                        key === "buyerType"
                          ? fiscalForm.buyerType === "JURIDICA"
                          : disabled ? false : Boolean(fiscalForm[key]);
                      return (
                        <button
                          key={key}
                          type="button"
                          disabled={isReadonly || disabled}
                          aria-disabled={isReadonly || disabled}
                          onClick={() => {
                            if (disabled) return;
                            toggleBuyerFiscalFlag(key, active);
                          }}
                          className={`flex min-h-8 min-w-0 items-center justify-center rounded-lg border px-2 py-1 text-center text-[10px] font-semibold leading-tight transition ${active
                              ? "border-[#0B3F64] bg-white text-[#0B3F64] shadow-sm"
                              : "border-sky-200 bg-white/70 text-[#0B3F64] hover:border-[#0B3F64]"
                            } ${disabled ? "cursor-not-allowed opacity-45 hover:border-sky-200" : ""}`}
                        >
                          {label}
                        </button>
                      );
                    })}
                  </div>

                  <MunicipalitySelect
                    value={fiscalForm.fiscalMunicipalityCode}
                    disabled={isReadonly}
                    onChange={(value) => setFiscalForm(prev => ({ ...prev, fiscalMunicipalityCode: value }))}
                    className="h-11 rounded-xl border-sky-200 px-3 py-0 shadow-none"
                  />

                  <div className="flex flex-col gap-1">
                    <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">ReteICA / ICA retenido (por mil)</span>
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      placeholder="Defecto (RUT)"
                      value={fiscalForm.reteIcaRateOverride !== undefined ? fiscalForm.reteIcaRateOverride : ""}
                      disabled={isReadonly}
                      onChange={(e) => {
                        const val = e.target.value === "" ? undefined : parseFloat(e.target.value);
                        setFiscalForm(prev => ({ ...prev, reteIcaRateOverride: val }));
                      }}
                      className="h-11 rounded-xl border border-slate-200 bg-white px-3 text-sm outline-none transition focus:border-[#0B3F64] placeholder:text-slate-400 disabled:bg-slate-50 disabled:text-slate-500"
                    />
                  </div>
                </>
              )}
            </>
          )}
        </div>

        {/* 4. Estado de venta & Medio de pago */}
        <div className="grid w-full min-w-0 grid-cols-[repeat(auto-fit,minmax(9rem,1fr))] gap-2">
          {/* Bookings show their attention state instead; same cell, so the grid keeps its shape. */}
          {isBookingForm ? (
            <div
              className="flex h-11 items-center justify-center gap-1.5 rounded-xl bg-slate-100 px-2 text-xs font-semibold text-slate-700"
              title="El turno queda confirmado. La venta se registra con «Finalizar atención»."
            >
              <span className="text-slate-500">Atención:</span>
              <span className="rounded-md bg-white px-2 py-1 text-slate-950 shadow-sm">Confirmado</span>
            </div>
          ) : <div>
            <span className="sr-only">
              Estado de venta
            </span>
            <div className="grid h-11 grid-cols-2 gap-1 rounded-xl bg-slate-100 p-1">
              <button
                type="button"
                disabled={isReadonly}
                onClick={() => setStatus("PENDIENTE")}
                className={`flex h-9 min-w-0 items-center justify-center rounded-lg border px-1 text-xs font-semibold transition-all text-center ${status === "PENDIENTE"
                    ? "border-transparent bg-white text-slate-950 shadow-sm disabled:opacity-90"
                    : "border-transparent text-slate-500 hover:text-slate-700 disabled:opacity-60"
                  }`}
              >
                Pendiente
              </button>
              {/* En el detalle (solo lectura) «Confirmado» es la acción de confirmar la venta pendiente. */}
              <button
                type="button"
                disabled={isReadonly && !confirmFromReadonly}
                onClick={() => (isReadonly ? onConfirmSale?.() : setStatus("CERRADO"))}
                className={`flex h-9 min-w-0 items-center justify-center rounded-lg border px-1 text-[10px] font-semibold transition-all text-center ${status === "CERRADO"
                    ? "border-transparent bg-white text-slate-950 shadow-sm disabled:opacity-90"
                    : "border-transparent text-slate-500 hover:text-slate-700 disabled:opacity-60"
                  }`}
              >
                Confirmado
              </button>
            </div>
          </div>}

          <div>
            <span className="sr-only">
              Medio de pago
            </span>
            <div className="grid h-11 grid-cols-2 gap-1 rounded-xl bg-slate-100 p-1">
              <button
                type="button"
                disabled={isReadonly}
                onClick={() => setPaymentMethod("CASH")}
                className={`flex h-9 min-w-0 items-center justify-center rounded-lg border px-1 text-xs font-semibold transition-all text-center ${paymentMethod === "CASH"
                    ? "border-transparent bg-[#0B3F64] text-white shadow-sm disabled:opacity-90"
                    : "border-transparent text-slate-500 hover:text-slate-700 disabled:opacity-60"
                  }`}
              >
                Efectivo
              </button>
              <button
                type="button"
                disabled={isReadonly}
                onClick={() => setPaymentMethod("BANK_TRANSFER")}
                className={`flex h-9 min-w-0 items-center justify-center rounded-lg border px-1 text-[10px] font-semibold transition-all text-center ${paymentMethod === "BANK_TRANSFER"
                    ? "border-transparent bg-[#0B3F64] text-white shadow-sm disabled:opacity-90"
                    : "border-transparent text-slate-500 hover:text-slate-700 disabled:opacity-60"
                  }`}
              >
                Transf.
              </button>
            </div>
          </div>
        </div>

        {/* 7. Previsualización fiscal */}
        {(taxSettingsEnabled || Boolean(sale?.fiscalSummary)) && (
          <SaleTaxPanel
            mode={isReadonly ? "readonly" : "create"}
            value={fiscalForm}
            onChange={(next) => setFiscalForm(taxSettingsEnabled ? normalizeBuyerFiscalExclusion(next) : next)}
            saleType={type}
            items={items.map((item) => ({
              itemId: item.itemId,
              quantity: normalizeQty(type, item.qty),
            }))}
            previewOnly={true}
            onPreviewChange={setTaxPreview}
            fiscalSummary={sale?.fiscalSummary}
            taxLines={sale?.taxLines}
            taxSettingsEnabled={taxSettingsEnabled}
          />
        )}

        <div className="h-4" />
      </>
    );
  };

  if (mode === "readonly") {
    return (
      <div className="space-y-4 rounded-[28px] bg-slate-50 p-4">
        {renderFormBody()}
      </div>
    );
  }

  if (mode === "edit" && !expanded) {
    return null;
  }

  return (
    <div
      inert={isSubmitting}
      className={`fixed inset-x-0 bottom-0 ${expanded ? "z-50" : "z-30"} px-3 py-3 lg:left-[408px] lg:right-0 pointer-events-none`}
      style={{ paddingBottom: "calc(12px + env(safe-area-inset-bottom))" }}
    >
      <div className="mx-auto w-full max-w-3xl pointer-events-auto">
        <div className="relative">
          {/* OVERLAY BACKDROP */}
          {expanded && (
            <div
              className="fixed inset-0 -z-10 bg-black/40 transition-opacity duration-300"
              onClick={onCancelComposer}
            />
          )}

          {/* EXPANDABLE MODAL CONTENT */}
          {expanded && (
            <div
              className="pointer-events-auto absolute bottom-[calc(100%+12px)] left-0 right-0 z-10 w-full rounded-[28px] overflow-hidden border border-slate-200 bg-white shadow-2xl animate-in slide-in-from-bottom-4 duration-300"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="px-6 pb-4 pt-5 border-b border-slate-100 flex items-center justify-between bg-white shrink-0">
                <div className="flex flex-col">
                  <h2 className="font-semibold text-slate-950 text-xl">
                    {mode === "edit" ? "Editar Venta" : "Nueva Venta"}
                  </h2>
                  <span className="text-[10px] font-medium text-slate-400 uppercase tracking-wider">
                    {mode === "edit" ? "EDICIÓN MANUAL" : "CREACIÓN MANUAL"}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={onCancelComposer}
                  className="rounded-full p-1.5 text-slate-400 hover:bg-slate-50 hover:text-slate-600 transition"
                  aria-label="Cerrar"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>

              <div className="max-h-[min(65vh,520px)] overflow-y-auto pt-4 pb-5 px-4 sm:px-5 custom-scrollbar scrollbar-thin scrollbar-thumb-neutral-300 scrollbar-track-transparent space-y-4">
                {renderFormBody()}
              </div>
            </div>
          )}

          {/* CHAT BAR */}
          <div className="rounded-3xl border border-slate-200 bg-white p-2 shadow-sm">
            <form
              className="flex min-w-0 items-center gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                if (expanded) {
                  handleSave();
                }
              }}
            >
              {/* Al cargar una venta el «+» no se muestra: se cierra con la X del encabezado o tocando fuera. */}
              {!expanded && (
                <button
                  type="button"
                  onClick={onOpenComposer}
                  className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-slate-500 transition hover:bg-slate-100/80 hover:text-slate-700 focus:outline-none focus:ring-2 focus:ring-[#0B3F64]/30 active:scale-95"
                  aria-label="Nueva venta"
                >
                  <Plus className="h-5 w-5" />
                </button>
              )}

              {expanded ? (
                <div className="flex h-full w-full min-w-0 flex-1 flex-wrap items-center justify-between gap-x-2 px-2 pt-0.5 leading-tight">
                  <span className="min-w-0 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                    {totalLabel}
                  </span>
                  <span className="ml-auto text-base font-semibold tabular-nums text-slate-950">
                    ${formatMoney(totalToDisplay)}
                  </span>
                </div>
              ) : (
                <>
                  <input
                    value={searchValue}
                    onChange={(e) => onSearchChange(e.target.value)}
                    placeholder={
                      searchCriterion === "CUSTOMER"
                        ? "Buscar cliente..."
                        : searchCriterion === "REFERENCE"
                          ? "Buscar ID o referencia..."
                          : searchCriterion === "INVOICE_NUMBER"
                            ? "Buscar número Factus..."
                            : searchCriterion === "CUFE"
                              ? "Buscar CUFE..."
                              : searchCriterion === "STATUS"
                                ? "Buscar estado..."
                                : "Buscar por cliente o ID..."
                    }
                    className="min-w-0 flex-1 border-none bg-transparent text-sm text-slate-800 placeholder:text-slate-400 focus:outline-none"
                  />
                  {electronicInvoicingEnabled && onSearchCriterionChange && (
                    <div className="relative shrink-0">
                      <button
                        type="button"
                        onClick={() => setIsSearchCriterionOpen((current) => !current)}
                        className="inline-flex h-9 items-center gap-1 rounded-full border border-slate-200 bg-white px-2.5 text-[11px] font-semibold text-slate-700 transition hover:bg-slate-50 sm:px-3 sm:text-xs"
                        aria-label="Criterio de búsqueda"
                        aria-expanded={isSearchCriterionOpen}
                      >
                        <span>
                          {(
                            {
                              GENERAL: "General",
                              CUSTOMER: "Cliente",
                              REFERENCE: "ID / referencia",
                              INVOICE_NUMBER: "Nº factura",
                              CUFE: "CUFE",
                              STATUS: "Estado",
                            } as Record<SalesSearchCriterion, string>
                          )[searchCriterion]}
                        </span>
                        <ChevronDown className="h-3.5 w-3.5" />
                      </button>

                      {isSearchCriterionOpen && (
                        <div className="absolute bottom-full right-0 z-30 mb-2 w-48 rounded-2xl border border-slate-200 bg-white p-1 shadow-lg">
                          {([
                            ["GENERAL", "General"],
                            ["CUSTOMER", "Cliente"],
                            ["REFERENCE", "ID / referencia"],
                            ["INVOICE_NUMBER", "Nº factura"],
                            ["CUFE", "CUFE"],
                            ["STATUS", "Estado"],
                          ] as Array<[SalesSearchCriterion, string]>).map(([value, label]) => (
                            <button
                              key={value}
                              type="button"
                              onClick={() => {
                                onSearchCriterionChange(value);
                                setIsSearchCriterionOpen(false);
                              }}
                              className="flex w-full items-center justify-between rounded-xl px-3 py-2 text-left text-sm text-slate-700 transition hover:bg-slate-50"
                            >
                              <span>{label}</span>
                              {searchCriterion === value && <Check className="h-4 w-4 text-[#0B3F64]" />}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </>
              )}

              <button
                type="submit"
                disabled={expanded && (items.length === 0 || isSubmitting)}
                className={cn(
                  "flex h-11 w-11 shrink-0 items-center justify-center rounded-full transition focus:outline-none focus:ring-2 focus:ring-[#0B3F64]/35 active:scale-95",
                  expanded && (items.length === 0 || isSubmitting)
                    ? "cursor-not-allowed bg-slate-200 text-slate-400"
                    : "bg-[#0B3F64] text-white hover:bg-[#0B3F64]/90"
                )}
                aria-label={expanded ? (mode === "edit" ? "Guardar cambios" : "Guardar venta") : "Buscar ventas"}
              >
                {expanded ? <Send className="h-4 w-4" /> : <Search className="h-4 w-4" />}
              </button>
            </form>

            {!expanded && onFilterStatusChange && (
              <div className="scrollbar-none mt-2 flex flex-nowrap items-center gap-2 overflow-x-auto overscroll-x-contain px-1 touch-pan-x sm:pl-12 sm:pr-2">
                {!fiscalFilterActive && <>
                <button
                  type="button"
                  onClick={() =>
                    onFilterStatusChange(filterStatus === "PENDING" ? "ALL" : "PENDING")
                  }
                  className={`shrink-0 whitespace-nowrap rounded-full border px-3 py-1.5 text-xs font-medium transition ${
                    filterStatus === "PENDING"
                      ? "border-[#0B3F64] bg-[#E6EFF5] text-[#0B3F64] font-semibold"
                      : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
                  }`}
                >
                  Pendientes{filterCounts ? ` (${filterCounts.pending})` : ""}
                </button>
                <button
                  type="button"
                  onClick={() =>
                    onFilterStatusChange(filterStatus === "CLOSED" ? "ALL" : "CLOSED")
                  }
                  className={`shrink-0 whitespace-nowrap rounded-full border px-3 py-1.5 text-xs font-medium transition ${
                    filterStatus === "CLOSED"
                      ? "border-[#0B3F64] bg-[#E6EFF5] text-[#0B3F64] font-semibold"
                      : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
                  }`}
                >
                  Cerradas{filterCounts ? ` (${filterCounts.closed})` : ""}
                </button>
                <button
                  type="button"
                  onClick={() =>
                    onFilterStatusChange(filterStatus === "CANCELLED" ? "ALL" : "CANCELLED")
                  }
                  className={`shrink-0 whitespace-nowrap rounded-full border px-3 py-1.5 text-xs font-medium transition ${
                    filterStatus === "CANCELLED"
                      ? "border-[#0B3F64] bg-[#E6EFF5] text-[#0B3F64] font-semibold"
                      : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
                  }`}
                >
                  Canceladas{filterCounts ? ` (${filterCounts.cancelled})` : ""}
                </button>
                <button
                  type="button"
                  onClick={() =>
                    onFilterStatusChange(filterStatus === "QUOTATIONS" ? "ALL" : "QUOTATIONS")
                  }
                  className={`shrink-0 whitespace-nowrap rounded-full border px-3 py-1.5 text-xs font-medium transition ${
                    filterStatus === "QUOTATIONS"
                      ? "border-violet-700 bg-violet-100 text-violet-800 font-semibold"
                      : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
                  }`}
                >
                  Cotizaciones{filterCounts ? ` (${filterCounts.quotations})` : ""}
                </button>
                </>}
                {electronicInvoicingEnabled && onFiscalFilterActiveChange && (
                  <button
                    type="button"
                    onClick={() => onFiscalFilterActiveChange(!fiscalFilterActive)}
                    className={`shrink-0 whitespace-nowrap rounded-full border px-3 py-1.5 text-xs font-medium transition ${
                      fiscalFilterActive
                        ? "border-[#0B3F64] bg-[#E6EFF5] font-semibold text-[#0B3F64]"
                        : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
                    }`}
                  >
                    Facturación electrónica
                  </button>
                )}
                {electronicInvoicingEnabled && fiscalFilterActive && onFiscalStatusFilterChange && (
                  <div className="flex shrink-0 flex-nowrap gap-2">
                    {([
                      ["ALL", "Todas fiscales"],
                      ["PENDING", "Pendientes fiscales"],
                      ["VALIDATED", "Validadas"],
                      ["ERROR", "Con error"],
                      ["CREDITED", "Anuladas"],
                    ] as Array<[FiscalSalesFilter, string]>).map(([value, label]) => (
                      <button
                        key={value}
                        type="button"
                        onClick={() => onFiscalStatusFilterChange(value)}
                        className={`shrink-0 whitespace-nowrap rounded-full border px-3 py-1.5 text-xs font-medium transition ${
                          fiscalStatusFilter === value
                            ? "border-[#0B3F64] bg-[#E6EFF5] font-semibold text-[#0B3F64]"
                            : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                )}
                {(filterStatus !== "ALL" || fiscalFilterActive || (searchValue && searchValue.trim() !== "")) && (
                  <button
                    type="button"
                    onClick={() => {
                      onFilterStatusChange("ALL");
                      onSearchChange("");
                      onFiscalFilterActiveChange?.(false);
                      onFiscalStatusFilterChange?.("ALL");
                      onSearchCriterionChange?.("GENERAL");
                    }}
                    className="shrink-0 whitespace-nowrap rounded-full px-3 py-1.5 text-xs text-slate-400 transition hover:bg-slate-50 hover:text-slate-600"
                  >
                    Limpiar filtros
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {customizing && (
        <div className="pointer-events-auto">
          <ProductOptionSelector
            item={customizing.item}
            quantity={customizing.quantity}
            initialSelections={customizing.initialSelections}
            onClose={() => setCustomizing(null)}
            onConfirm={({ optionSelections, optionNames, unitPrice }) => {
              if (customizing.editIdx !== undefined) {
                setItems((current) =>
                  current.map((line, idx) =>
                    idx === customizing.editIdx
                      ? { ...line, optionSelections, optionNames, price: unitPrice }
                      : line
                  )
                );
              } else {
                setItems((current) => [
                  ...current,
                  {
                    itemId: customizing.item.id,
                    qty: customizing.quantity,
                    name: customizing.item.name,
                    price: unitPrice,
                    itemType: customizing.item.type,
                    saleConcept: customizing.item.saleConcept ?? fallbackConceptForType(customizing.item.type),
                    durationMin: customizing.item.durationMinutes,
                    optionSelections,
                    optionNames,
                  },
                ]);
              }
              setNewItem({ itemId: "", qty: 1 });
              setCustomizing(null);
            }}
          />
        </div>
      )}
    </div>
  );
}
