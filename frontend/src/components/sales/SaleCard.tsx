"use client";

import { useState, useEffect } from "react";
import { useRouter } from "next/navigation";
import { Check, CheckCheck, ExternalLink, MessageCircle, MoreVertical, AlertTriangle, Eye, X, Pencil, Trash2, FileText, Truck, ReceiptText } from "lucide-react";
import type { DocumentKind } from "@/src/components/commercial-documents/types";
import { saleDocumentKinds, DOCUMENT_LABEL } from "@/src/lib/sales/saleDocument";
import type { Sale } from "@/src/types/sales";
import type { FiscalDocument } from "@/src/types/fiscal-documents";
import { useSaleBadge, canUseSaleAction } from "@/src/lib/sales/salePresentation";import CardActionsMenu, { cardMenuActionClass } from "./CardActionsMenu";
import { formatBusinessTime } from "@/src/lib/businessDate";
import SaleFiscalSummary from "./SaleFiscalSummary";
import { getCached } from "@/src/lib/cache";
import { api } from "@/src/lib/api";
import FiscalDocumentMenu from "./FiscalDocumentMenu";
import { FISCAL_STATUS_PRESENTATION } from "@/src/lib/fiscalPresentation";

function calcTotal(sale: Sale) {
  if (sale.total !== undefined) return sale.total;
  return sale.items.reduce((acc, it) => acc + (it.price ?? 0), 0);
}

function formatRef(id: string) {
  return `#${id.slice(0, 4).toUpperCase()}`;
}

function formatDisplayMoney(value: number) {
  return new Intl.NumberFormat("es-AR", {
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  }).format(value ?? 0);
}

function formatTime(iso?: string) {
  if (!iso) return "";
  const d = new Date(iso);
  if (isNaN(d.getTime())) return "";
  return formatBusinessTime(d);
}

function formatAppointment(iso?: string) {
  if (!iso) return "";
  const d = new Date(iso);
  if (isNaN(d.getTime())) return "";
  
  const day = String(d.getDate()).padStart(2, '0');
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const year = d.getFullYear();
  
  let hours = d.getHours();
  const minutes = String(d.getMinutes()).padStart(2, '0');
  const ampm = hours >= 12 ? 'p. m.' : 'a. m.';
  hours = hours % 12;
  hours = hours ? hours : 12; // the hour '0' should be '12'
  const hoursStr = String(hours).padStart(2, '0');
  
  return `${day}/${month}/${year}, ${hoursStr}:${minutes} ${ampm}`;
}

function getInitial(name?: string | null) {
  const trimmed = (name ?? "").trim();
  if (!trimmed) return "C";
  return trimmed.charAt(0).toUpperCase();
}

type Props = {
  sale: Sale;
  selected?: boolean;
  onSelect?: () => void;
  onDetails?: (sale: Sale) => void;
  onComplete?: (sale: Sale) => void;
  onCancelReservation?: (sale: Sale) => void;
  onNoShow?: (sale: Sale) => void;
  onEdit?: (sale: Sale) => void;
  onDelete?: (sale: Sale) => void;
  onReceipt?: (sale: Sale) => void;
  onSendWhatsApp?: (sale: Sale) => void;
  taxSettingsEnabled?: boolean;
  fiscalDocument?: FiscalDocument;
  creditNote?: FiscalDocument;
  onFiscalView?: (document: FiscalDocument) => void;
  onFiscalReceipt?: (sale: Sale, document: FiscalDocument) => void;
  onFiscalDownload?: (document: FiscalDocument, kind: "pdf" | "xml") => void;
  onFiscalDispatch?: (document: FiscalDocument) => void;
  onFiscalRetry?: (document: FiscalDocument) => void;
  onFiscalAnnul?: (document: FiscalDocument) => void;
  onCompleteAnnulment?: (document: FiscalDocument) => void;
  canGenerateElectronicInvoice?: boolean;
  factusEnabled?: boolean;
  onGenerateElectronicInvoice?: (sale: Sale) => void;
  onViewDocument?: (sale: Sale, kind: DocumentKind) => void;
};

function getItemUnitPrice(it: Sale["items"][number]) {
  if (typeof it.unitPrice === "number" && Number.isFinite(it.unitPrice) && it.unitPrice > 0) {
    return it.unitPrice;
  }
  if (it.qty > 0 && typeof it.price === "number" && Number.isFinite(it.price)) {
    return it.price / it.qty;
  }
  return it.unitPrice ?? it.price ?? 0;
}

export default function SaleCard({
  sale,
  selected = false,
  onSelect,
  onDetails, onComplete, onCancelReservation, onNoShow, onEdit, onDelete,
  onReceipt,
  onSendWhatsApp,
  taxSettingsEnabled = false,
  fiscalDocument,
  creditNote,
  onFiscalView,
  onFiscalReceipt,
  onFiscalDownload,
  onFiscalDispatch,
  onFiscalRetry,
  onFiscalAnnul,
  onCompleteAnnulment,
  canGenerateElectronicInvoice = false,
  factusEnabled = false,
  onGenerateElectronicInvoice,
  onViewDocument,
}: Props) {
  const router = useRouter();
  const [hasPriceDivergence, setHasPriceDivergence] = useState(false);
  const [commercialMenuOpen, setCommercialMenuOpen] = useState(false);

  useEffect(() => {
    if (sale.status === "CERRADO" || sale.status === "CONFIRMADO" || sale.status === "FINALIZADA" || sale.status === "CANCELADO" || !sale.items?.length) {
      setHasPriceDivergence(false);
      return;
    }

    let isMounted = true;
    getCached<any[]>("sales-catalog-items", 30000, () => api<any[]>("/items?context=sales"))
      .then((catalogItems) => {
        if (!isMounted || !catalogItems?.length) return;
        const divergence = sale.items.some((it) => {
          const bi = catalogItems.find((b) => b.id === it.itemId);
          if (!bi) return false;
          let optionsDelta = 0;
          const selections = it.optionSelections ?? it.options;
          if (bi.optionGroups && selections?.length) {
            for (const sel of selections) {
              if (sel.action === "REMOVE") continue;
              const group = bi.optionGroups.find((g: any) => g.id === sel.groupId);
              const opt = group?.options?.find((o: any) => o.id === sel.optionId);
              if (opt) optionsDelta += Number(opt.priceDelta ?? 0);
            }
          }
          const expectedCatalogPrice = Number(bi.price) + optionsDelta;
          const unitPrice = typeof it.unitPrice === "number" && Number.isFinite(it.unitPrice) && it.unitPrice > 0
            ? it.unitPrice
            : (it.qty > 0 && typeof it.price === "number" ? it.price / it.qty : it.unitPrice ?? 0);

          return Math.abs(expectedCatalogPrice - unitPrice) > 0.01;
        });

        setHasPriceDivergence(divergence);
      })
      .catch(() => {});

    return () => {
      isMounted = false;
    };
  }, [sale]);

  const total = calcTotal(sale);
  const presentation = useSaleBadge(sale)!;
  const styles = presentation.styles;
  const operational = presentation.operational;
  const fiscalPresentation = fiscalDocument
    ? FISCAL_STATUS_PRESENTATION[fiscalDocument.status]
    : null;

  const handleDetails = () => {
    if (selected) {
      onSelect?.();
      return;
    }
    if (onDetails) return onDetails(sale);
    router.push(`/ventas/${sale.id}`);
  };

  const reservationActions = (close: () => void) => {
    const run = (action: () => void) => { close(); action(); };
    // «Cancelar reserva» solo en reservas o ventas con turno: una venta normal se quita con «Eliminar».
    const isReservation = sale.sourceType === 'RESERVATION' || Boolean(sale.scheduledAt);
    return <>
      {onComplete && canUseSaleAction(sale, 'complete') && <button type="button" className={cardMenuActionClass} onClick={() => run(() => onComplete(sale))}><Check size={16} />Finalizar atención</button>}
      {onCancelReservation && isReservation && canUseSaleAction(sale, 'cancel') && <button type="button" className={`${cardMenuActionClass} text-rose-700`} onClick={() => run(() => onCancelReservation(sale))}><X size={16} />Cancelar reserva</button>}
      {onNoShow && canUseSaleAction(sale, 'noShow') && <button type="button" className={`${cardMenuActionClass} text-rose-700`} onClick={() => run(() => onNoShow(sale))}><X size={16} />No asistió</button>}
      {onEdit && canUseSaleAction(sale, 'edit') && <button type="button" className={cardMenuActionClass} onClick={() => run(() => onEdit(sale))}><Pencil size={16} />Editar</button>}
      {onDelete && canUseSaleAction(sale, 'delete') && <button type="button" className={`${cardMenuActionClass} text-rose-700`} onClick={() => run(() => onDelete(sale))}><Trash2 size={16} />Eliminar</button>}
      <button type="button" className={cardMenuActionClass} onClick={() => run(handleDetails)}><Eye size={16} />Ver detalles</button>
      {documentActions(close)}
    </>;
  };

  const documentKinds = saleDocumentKinds(sale, fiscalDocument?.status);
  // Cerrada sin factura: factura electrónica, comprobante de pago y (productos) orden de entrega.
  const showReceipt = !fiscalDocument && sale.status === "CERRADO" && Boolean(onReceipt);
  const documentActions = (close: () => void) => <>
    {showReceipt && <button type="button" className={cardMenuActionClass} onClick={() => { close(); onReceipt?.(sale); }}><ReceiptText size={16} />Comprobante de pago</button>}
    {onViewDocument && documentKinds.map((kind) => (
      <button key={kind} type="button" className={cardMenuActionClass} onClick={() => { close(); onViewDocument(sale, kind); }}>
        {kind === "quotation" ? <FileText size={16} /> : <Truck size={16} />}{DOCUMENT_LABEL[kind]}
      </button>
    ))}
  </>;
  const hasDocuments = showReceipt || (Boolean(onViewDocument) && documentKinds.length > 0);
  // Botón principal según el estado (prototipo del menú de Ventas).
  const primary = !fiscalDocument && onViewDocument && documentKinds.includes("quotation") && sale.status !== "CONFIRMADO" && sale.status !== "FINALIZADA"
    ? { label: "Ver cotización", run: () => onViewDocument(sale, "quotation") }
    : !fiscalDocument && sale.status === "CERRADO"
      ? { label: "Ver comprobante", run: undefined }
      : { label: "Ver factura", run: undefined };

  return (
    <div
      onClick={handleDetails}
      className={`bg-white rounded-xl shadow-sm border overflow-hidden select-none cursor-pointer ${selected
          ? "border-emerald-500 bg-emerald-50/10 shadow-md"
          : "border-slate-100 hover:shadow-md"
        }`}
    >
      <div className="p-4">
        <div className="flex justify-between items-start mb-3 gap-3">
          <div className="flex min-w-0 items-center gap-3">
            <div className="w-10 h-10 rounded-full bg-emerald-50 text-emerald-700 font-bold text-sm flex items-center justify-center border border-emerald-200/60 shrink-0 shadow-sm">
              {getInitial(sale.customerName)}
            </div>
            <div className="min-w-0">
              <h3 className="text-sm font-medium text-slate-800 leading-tight truncate">
                {sale.customerName ?? "Consumidor Final"}
              </h3>
              <p className="text-[10px] text-slate-400 font-normal">
                Ref: {formatRef(sale.id)}
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {hasPriceDivergence && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  if (onDetails) return onDetails(sale);
                  router.push(`/ventas/${sale.id}`);
                }}
                className="inline-flex items-center justify-center p-1.5 rounded-full bg-amber-100 text-amber-900 border border-amber-400 animate-pulse hover:animate-none hover:bg-amber-200 transition cursor-pointer"
                title="El precio registrado difiere del precio actual del catálogo (Ver advertencia)"
                aria-label="Ver advertencia de precio"
              >
                <AlertTriangle size={13} className="text-amber-800 shrink-0" />
              </button>
            )}

            <span className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold ${(operational ? styles.badge : fiscalPresentation?.badge ?? styles.badge)}`}>
              <span className={`h-1.5 w-1.5 rounded-full ${(operational ? styles.dotColor : fiscalPresentation?.dot ?? styles.dotColor)}`} />
              {(operational ? styles.label : fiscalPresentation?.label ?? styles.label)}
            </span>
            {fiscalPresentation && fiscalDocument && onFiscalView && onFiscalDownload && onFiscalDispatch && onFiscalRetry && onFiscalAnnul && onCompleteAnnulment ? (
              <FiscalDocumentMenu
                leadingActions={operational ? reservationActions : hasDocuments ? documentActions : undefined}
                document={fiscalDocument}
                canEmit={factusEnabled}
                creditNote={creditNote}
                onView={onFiscalView}
                onViewReceipt={(document) => onFiscalReceipt?.(sale, document)}
                onDownload={onFiscalDownload}
                onDispatch={onFiscalDispatch}
                onRetry={onFiscalRetry}
                onAnnul={onFiscalAnnul}
                onCompleteAnnulment={onCompleteAnnulment}
              />
            ) : operational ? <CardActionsMenu open={commercialMenuOpen} onOpenChange={setCommercialMenuOpen}>
              {reservationActions(() => setCommercialMenuOpen(false))}
              {canGenerateElectronicInvoice && onGenerateElectronicInvoice && <button type="button" className={cardMenuActionClass} onClick={() => { setCommercialMenuOpen(false); onGenerateElectronicInvoice(sale); }}>Generar factura electrónica</button>}
            </CardActionsMenu> : canGenerateElectronicInvoice && onGenerateElectronicInvoice ? (
              <div className="relative" onClick={(event) => event.stopPropagation()}>
                <button type="button" aria-label="Opciones de venta" aria-expanded={commercialMenuOpen} onClick={() => setCommercialMenuOpen((open) => !open)} className="grid h-7 w-7 place-items-center rounded-full text-slate-400 hover:bg-slate-50"><MoreVertical className="h-4 w-4" /></button>
                {commercialMenuOpen && <div className="absolute right-0 top-8 z-30 w-56 rounded-xl border border-slate-100 bg-white p-1.5 shadow-xl">
                  <button type="button" className="w-full rounded-lg px-3 py-2 text-left text-xs font-semibold text-slate-700 hover:bg-slate-50" onClick={() => { setCommercialMenuOpen(false); if (onDetails) onDetails(sale); else router.push(`/ventas/${sale.id}`); }}>Ver detalles</button>
                  <button type="button" className="w-full rounded-lg px-3 py-2 text-left text-xs font-semibold text-slate-700 hover:bg-slate-50" onClick={() => { setCommercialMenuOpen(false); onGenerateElectronicInvoice(sale); }}>Generar factura electrónica</button>
                  {documentActions(() => setCommercialMenuOpen(false))}
                </div>}
              </div>
            ) : hasDocuments ? <CardActionsMenu open={commercialMenuOpen} onOpenChange={setCommercialMenuOpen}>
              {reservationActions(() => setCommercialMenuOpen(false))}
            </CardActionsMenu> : <button
              type="button"
              aria-label="Ver detalles"
              onClick={(e) => {
                e.stopPropagation();
                if (onDetails) return onDetails(sale);
                router.push(`/ventas/${sale.id}`);
              }}
              className="grid h-7 w-7 place-items-center rounded-full text-slate-300 hover:bg-slate-50"
            >
              <MoreVertical className="h-4 w-4" />
            </button>}
          </div>
        </div>

        <div className="bg-slate-50/50 rounded-xl p-3 mb-3 border border-slate-100">
          <div className="space-y-2">
            {sale.items.map((it, idx) => {
              const unitPrice = getItemUnitPrice(it);
              const lineTotal = (it.unitPrice != null && it.unitPrice > 0 ? it.unitPrice : unitPrice) * it.qty;

              return (
                <div key={`${sale.id}-${idx}`} className="text-xs">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex-1 min-w-0">
                      <span className="text-slate-700 font-medium truncate block">
                        {it.name}
                      </span>
                      <span className="text-[10px] text-slate-400 font-normal block leading-tight">
                        ${formatDisplayMoney(unitPrice)} c/u
                      </span>
                    </div>
                    <div className="flex items-center gap-2 shrink-0 pt-0.5">
                      <span className="bg-white border border-slate-200 text-slate-700 font-medium px-2 py-0.5 rounded-lg min-w-[28px] text-center shadow-sm text-[10px]">
                        {it.qty}
                      </span>
                      <span className="font-semibold text-slate-700 tabular-nums min-w-[60px] text-right">
                        ${formatDisplayMoney(lineTotal > 0 ? lineTotal : unitPrice * it.qty)}
                      </span>
                    </div>
                  </div>
                  {it.options?.length ? (
                    <div className="mt-1 truncate pl-1 text-[11px] font-medium text-slate-500">
                      {it.options.map((option) => option.optionName).join(", ")}
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>

          <div className="pt-2 mt-1 border-t border-slate-200/60 flex justify-between items-center gap-3">
            <span className="text-[10px] font-medium text-slate-400 uppercase tracking-wider">
              Monto total
            </span>
            <span className="text-sm font-semibold text-slate-900 tabular-nums">
              ${formatDisplayMoney(total)}
            </span>
          </div>

          {sale.type === "SERVICIO" && sale.scheduledAt && (
            <div className="mt-2 rounded-full border border-[#0B3F64] bg-white px-4 py-1.5 text-[11px] font-semibold text-[#0B3F64]">
              Turno: {formatAppointment(sale.scheduledAt)}
            </div>
          )}
        </div>

        {operational && fiscalPresentation && <div className="mb-2 text-xs text-slate-600">Factura: <span className={`inline-flex rounded-full px-2 py-0.5 ${fiscalPresentation.badge}`}>{fiscalPresentation.label}</span></div>}
        <div className="mb-3">
          <SaleFiscalSummary
            summary={sale.fiscalSummary}
            taxSettingsEnabled={taxSettingsEnabled}
          />
        </div>

        <div className="flex items-center gap-2">
          {onSendWhatsApp && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onSendWhatsApp(sale);
              }}
              disabled={!sale.customerWhatsapp}
              className="flex-[2] flex items-center justify-center gap-2 bg-[#25D366] hover:bg-[#20bd5b] text-white py-2.5 rounded-xl font-medium text-xs transition-colors shadow-sm uppercase tracking-wide disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <MessageCircle className="h-3.5 w-3.5 fill-white" />
              WhatsApp
            </button>
          )}

          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              if (primary.run) return primary.run();
              if (onReceipt) return onReceipt(sale);
              if (onDetails) return onDetails(sale);
              router.push(`/ventas/${sale.id}`);
            }}
            className="flex-[1] flex items-center justify-center gap-2 bg-white border border-slate-200 text-[#0B3F64] py-2.5 rounded-full font-bold text-[10px] hover:bg-slate-50 transition-colors uppercase tracking-wider shadow-sm"
          >
            <ExternalLink className="h-3.5 w-3.5 text-[#0B3F64]" />
            {primary.label}
          </button>
        </div>

        <div className="flex justify-between items-center mt-3 pt-3 border-t border-slate-50">
          <div className="flex items-center gap-1.5 flex-wrap">
            {sale.origin && (
              <span className="text-[11px] font-medium px-2 py-0.5 rounded-md bg-slate-100 text-slate-500">
                {sale.origin === "PUBLIC_STORE" ? "Catálogo" : "Manual"}
              </span>
            )}
            {sale.paymentMethod && (
              <span className="text-[11px] font-medium px-2 py-0.5 rounded-md bg-slate-100 text-slate-500">
                {sale.paymentMethod === "BANK_TRANSFER" ? "Transferencia" : "Efectivo"}
              </span>
            )}
          </div>
          <span className="flex items-center gap-1 text-[10px] font-medium text-slate-500 shrink-0">
            {formatTime(sale.createdAt)}
            {fiscalPresentation ? (
              fiscalPresentation.ticks === 2
                ? <CheckCheck className={`h-4 w-4 ${fiscalPresentation.tickClass}`} />
                : <Check className={`h-4 w-4 ${fiscalPresentation.tickClass}`} />
            ) : <CheckCheck className="w-4 h-4 text-[#34b7f1]" />}
          </span>
        </div>
      </div>
    </div>
  );
}
