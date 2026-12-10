"use client";

import { publicPriceLabel, publicCartTotal } from "@/src/lib/publicCatalog";
import { type ReactNode } from "react";
import { FileText, ShoppingBag, Minus, Plus, Pencil, Trash2, X } from "lucide-react";
import toast from "react-hot-toast";
import { validatePhoneNumber } from "@/src/constants/countryCodes";

interface CartItem {
  id: string;
  cartKey?: string;
  name: string;
  price: number | null;
  unavailable?: boolean;
  quantity: number;
  selectedOptionNames?: string[];
  excludedOptionalIngredientNames?: string[];
}

type Props = {
  items: CartItem[];
  onIncreaseQty: (id: string) => void;
  onDecreaseQty: (id: string) => void;
  onEdit?: (id: string) => void;
  onRemove?: (id: string) => void;
  customerName: string;
  documentNumber: string;
  countryCode: string;
  phoneNumber: string;
  paymentMethod: "CASH" | "BANK_TRANSFER";
  onPaymentMethodChange: (val: "CASH" | "BANK_TRANSFER") => void;
  onConfirm: (documentVal?: string) => void;
  onClose: () => void;
  onConsult?: () => void;
  consultationAvailable?: boolean;
  isCatalogChecking?: boolean;
  catalogError?: boolean;
  submitting?: boolean;
  taxPreviewContent?: ReactNode;
  fiscalContent?: ReactNode;
  /** Total fiscal calculado por el backend; no cambia el subtotal comercial. */
  payableTotal?: number;
  isFiscalTotalPending?: boolean;
  hasFiscalTotalError?: boolean;
  /** Si se pasa, aparece «Solicitar cotización»: no cobra ni descuenta inventario. */
  onRequestQuotation?: (documentVal?: string) => void;
  isRequestingQuotation?: boolean;
};

export default function CartSummary({
  items,
  onIncreaseQty,
  onDecreaseQty,
  onEdit,
  onRemove,
  customerName,
  documentNumber,
  countryCode,
  phoneNumber,
  paymentMethod,
  onPaymentMethodChange,
  onConfirm,
  onClose,
  taxPreviewContent,
  fiscalContent,
  payableTotal,
  isFiscalTotalPending = false,
  hasFiscalTotalError = false,
  onConsult,
  consultationAvailable = false,
  isCatalogChecking = false,
  catalogError = false,
  submitting = false,
  onRequestQuotation,
  isRequestingQuotation = false,
}: Props) {
  const lineSubtotal = publicCartTotal(items);
  const needsConsultation = lineSubtotal === null;
  const unavailable = items.some((item) => item.unavailable);
  const blocked = unavailable || isCatalogChecking || catalogError || submitting;
  const total = needsConsultation ? null : payableTotal ?? lineSubtotal;

  const formatPrice = (value: number) => {
    return value.toLocaleString("es-CO", {
      minimumFractionDigits: 0,
      maximumFractionDigits: 0,
    });
  };

  // Validaciones básicas de formulario
  const isNameValid = customerName.trim().length >= 3;
  const { isValid: isPhoneValid } = validatePhoneNumber(countryCode, phoneNumber);
  const isFormValid =
    !blocked &&
    !needsConsultation &&
    isNameValid &&
    isPhoneValid &&
    items.length > 0 &&
    !isFiscalTotalPending &&
    !hasFiscalTotalError;

  const validate = (checkFiscalTotal = true) => {
    if (items.length === 0) {
      toast.error("El carrito está vacío.");
      return false;
    }
    // La cotización no usa el total fiscal: no debe bloquearse mientras se calcula.
    if (checkFiscalTotal && isFiscalTotalPending) {
      toast.error("Estamos calculando el total de tu pedido.");
      return false;
    }
    if (checkFiscalTotal && hasFiscalTotalError) {
      toast.error("No fue posible calcular el total de tu pedido. Intenta nuevamente.");
      return false;
    }
    if (customerName.trim().length < 3) {
      toast.error("Por favor, ingresa tu nombre completo (mínimo 3 caracteres).");
      return false;
    }
    const { isValid, error } = validatePhoneNumber(countryCode, phoneNumber);
    if (!isValid) {
      toast.error(error || "El número de teléfono es incorrecto.");
      return false;
    }
    return true;
  };

  const handleConfirm = () => {
    if (needsConsultation || blocked) return;
    if (validate()) onConfirm(documentNumber);
  };

  // Admite líneas sin precio (unitPrice null), pero no un carrito sin verificar o con líneas no disponibles.
  const handleRequestQuotation = () => {
    if (blocked || isRequestingQuotation) return;
    if (validate(false)) onRequestQuotation?.(documentNumber);
  };

  return (
    <div className="relative flex max-h-[90dvh] w-full max-w-md flex-col overflow-hidden rounded-3xl border border-neutral-100/50 bg-white shadow-2xl sm:max-h-[92dvh]">
      {/* Close Button */}
      <button
        type="button"
        disabled={submitting} onClick={onClose}
        className="absolute top-4 right-4 p-2 rounded-full text-neutral-400 hover:text-neutral-700 hover:bg-neutral-50 transition z-10 cursor-pointer"
        aria-label="Cerrar modal"
      >
        <X size={18} />
      </button>

      {/* Header Banner - Fondo Blanco e Iconografía Lineal Verde */}
      <div className="flex shrink-0 items-center gap-3 border-b border-neutral-100 px-5 pb-4 pt-5 sm:px-6 sm:pt-6">
        <ShoppingBag className="h-5 w-5 text-emerald-500" />
        <div>
          <h2 className="text-[17px] font-semibold text-neutral-800 leading-tight">Resumen de Pedido</h2>
          <p className="text-[11px] text-neutral-400 font-medium mt-0.5">{needsConsultation ? "Consulta los precios de tu selección" : "Gestiona tu pago de forma clara"}</p>
        </div>
      </div>

      {/* Content Area */}
      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-5 sm:p-6">
        {/* Products List */}
        <div className="space-y-3">
          {items.map((item) => (
            <div
              key={item.cartKey ?? item.id}
              className="flex items-center justify-between gap-4 p-3 bg-neutral-50/50 rounded-xl border border-neutral-100"
            >
              <div className="min-w-0 flex-1">
                <span className="block text-sm font-semibold text-neutral-800 truncate">
                  {item.name}
                </span>
                <span className="block text-sm font-medium text-emerald-600 mt-0.5">
                  {item.unavailable ? "No disponible" : publicPriceLabel(item.price)}
                </span>
                {item.selectedOptionNames?.length ? (
                  <span className="mt-1 block text-[11px] font-semibold text-neutral-500">
                    Opciones: {item.selectedOptionNames.join(", ")}
                  </span>
                ) : null}
                {item.excludedOptionalIngredientNames?.length ? (
                  <span className="mt-1 block text-[11px] font-semibold text-neutral-500">
                    Sin: {item.excludedOptionalIngredientNames.join(", ")}
                  </span>
                ) : null}
              </div>

              {/* Quantity controller */}
              <div className="flex items-center gap-2 bg-neutral-100 rounded-full px-2.5 py-1 shrink-0">
                <button
                  type="button"
                  disabled={submitting} onClick={() => onDecreaseQty(item.cartKey ?? item.id)}
                  className="text-neutral-500 hover:text-neutral-800 font-semibold text-sm w-4 h-4 flex items-center justify-center transition"
                >
                  <Minus size={12} />
                </button>
                <span className="text-xs font-semibold text-neutral-700 w-4 text-center select-none">
                  {item.quantity}
                </span>
                <button
                  type="button"
                  disabled={submitting} onClick={() => onIncreaseQty(item.cartKey ?? item.id)}
                  className="text-neutral-500 hover:text-neutral-800 font-semibold text-sm w-4 h-4 flex items-center justify-center transition"
                >
                  <Plus size={12} />
                </button>
              </div>
              <div className="flex shrink-0 gap-1">
                {onEdit && (
                  <button type="button" disabled={submitting} onClick={() => onEdit(item.cartKey ?? item.id)} className="p-1.5 text-neutral-400 hover:text-emerald-600" aria-label="Editar producto">
                    <Pencil size={14} />
                  </button>
                )}
                {onRemove && (
                  <button type="button" disabled={submitting} onClick={() => onRemove(item.cartKey ?? item.id)} className="p-1.5 text-neutral-400 hover:text-rose-600" aria-label="Eliminar producto">
                    <Trash2 size={14} />
                  </button>
                )}
              </div>
            </div>
          ))}

          {items.length === 0 && (
            <div className="text-center py-6 text-xs text-neutral-400 font-medium uppercase tracking-wider">
              Tu carrito está vacío
            </div>
          )}
        </div>

        {!needsConsultation && fiscalContent}

        {!needsConsultation && <div>
          <span className="sr-only">Medio de pago</span>
          <div className="grid h-11 grid-cols-2 gap-1 rounded-xl bg-slate-100 p-1">
            <button
              type="button"
              aria-pressed={paymentMethod === "CASH"}
              onClick={() => onPaymentMethodChange("CASH")}
              className={`flex h-9 items-center justify-center rounded-lg border px-2 text-xs font-semibold transition-all ${paymentMethod === "CASH"
                ? "border-transparent bg-[#0B3F64] text-white shadow-sm"
                : "border-transparent text-slate-500 hover:text-slate-700"
                }`}
            >
              Efectivo
            </button>
            <button
              type="button"
              aria-pressed={paymentMethod === "BANK_TRANSFER"}
              onClick={() => onPaymentMethodChange("BANK_TRANSFER")}
              className={`flex h-9 items-center justify-center rounded-lg border px-2 text-xs font-semibold transition-all ${paymentMethod === "BANK_TRANSFER"
                ? "border-transparent bg-[#0B3F64] text-white shadow-sm"
                : "border-transparent text-slate-500 hover:text-slate-700"
                }`}
            >
              Transferencia
            </button>
          </div>
        </div>}

        {!needsConsultation && !blocked && taxPreviewContent}

      </div>

      <div className="shrink-0 border-t border-neutral-100 bg-white px-5 pb-5 pt-4 sm:px-6 sm:pb-6">
        <div className="flex items-center justify-between">
          <span className="text-base font-medium text-neutral-800">{needsConsultation ? "Total a consultar" : "Total a pagar"}</span>
          <span className="text-2xl font-semibold text-neutral-900">
            {needsConsultation ? "—" : blocked ? "Por verificar" : isFiscalTotalPending ? "Calculando…" : hasFiscalTotalError ? "No disponible" : `$${formatPrice(total!)}`}
          </span>
        </div>

        {unavailable && <p role="status" className="mt-2 text-sm text-amber-700">Hay productos no disponibles. Retíralos para continuar.</p>}
        {catalogError && <p role="status" className="mt-2 text-sm text-amber-700">No pudimos verificar el catálogo. Vuelve a abrir el carrito para reintentar.</p>}
        {needsConsultation && !consultationAvailable && <p role="status" className="mt-2 text-sm text-amber-700">El negocio no tiene un número de WhatsApp válido para consultas.</p>}
        {needsConsultation ? (
          <button type="button" onClick={() => { if (!blocked && consultationAvailable) onConsult?.(); }}
            disabled={blocked || !consultationAvailable || !onConsult}
            className="mt-4 h-12 w-full rounded-xl bg-emerald-600 text-sm font-medium text-white disabled:opacity-50">
            Consultar por WhatsApp
          </button>
        ) : <button
          type="button"
          onClick={handleConfirm}
          disabled={!isFormValid}
          className={`mt-4 flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-emerald-500 text-sm font-medium text-white shadow-md transition hover:bg-emerald-600 ${!isFormValid ? "cursor-not-allowed opacity-50" : ""
            }`}
        >
          <ShoppingBag size={16} />
          Confirmar Pedido
        </button>}

        {onRequestQuotation && (
          <button
            type="button"
            onClick={handleRequestQuotation}
            disabled={blocked || isRequestingQuotation || items.length === 0}
            className="mt-2 flex h-11 w-full items-center justify-center gap-2 rounded-xl border border-violet-200 bg-violet-50 text-sm font-medium text-violet-800 transition hover:bg-violet-100 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <FileText size={16} />
            {isRequestingQuotation ? "Enviando…" : "Solicitar cotización"}
          </button>
        )}
      </div>
    </div>
  );
}
