"use client";

// ────────────────────────────────────────────────────────────────────────
// Selector de hora en formato 12h AM/PM (Colombia).
// Recibe y emite strings en formato 24h ("14:30") para compatibilidad
// con el estado interno del formulario y la API.
// ────────────────────────────────────────────────────────────────────────
export function TimeSelectAMPM({
  value,
  onChange,
  className,
}: {
  value: string;
  onChange: (val: string) => void;
  className?: string;
}) {
  const parts = value.split(":");
  const h24 = parseInt(parts[0] ?? "8", 10);
  const min = parseInt(parts[1] ?? "0", 10);
  const isPM = h24 >= 12;
  const h12 = h24 % 12 || 12;

  function emit(nh12: number, nm: number, nIsPM: boolean) {
    let h = nh12 === 12 ? 0 : nh12;
    if (nIsPM) h += 12;
    onChange(`${String(h).padStart(2, "0")}:${String(nm).padStart(2, "0")}`);
  }

  return (
    <div className={`flex items-center ${className ?? ""}`}>
      {/* Contenedor interno integrado */}
      <div className="flex items-center bg-gray-50 border border-gray-300 rounded-md px-1.5 py-1 @max-sm/schedule:px-0.5 @max-sm/schedule:py-0 focus-within:border-[#0B3F64]">
        <select
          aria-label="Hora"
          value={h12}
          onChange={(e) => emit(Number(e.target.value), min, isPM)}
          className="w-7 @max-sm/schedule:h-9 @max-sm/schedule:w-6 text-center bg-transparent border-none outline-none p-0 text-sm appearance-none font-semibold cursor-pointer text-neutral-800"
        >
          {Array.from({ length: 12 }, (_, i) => i + 1).map((h) => (
            <option key={h} value={h}>{String(h).padStart(2, "0")}</option>
          ))}
        </select>

        <span className="text-gray-400 px-0.5 @max-sm/schedule:px-0 text-sm select-none font-semibold">:</span>

        <select
          aria-label="Minuto"
          value={min}
          onChange={(e) => emit(h12, Number(e.target.value), isPM)}
          className="w-7 @max-sm/schedule:h-9 @max-sm/schedule:w-6 text-center bg-transparent border-none outline-none p-0 text-sm appearance-none font-semibold cursor-pointer text-neutral-800"
        >
          {/* Every minute, so saved values such as 08:05 are shown as they are, never rounded. */}
          {Array.from({ length: 60 }, (_, m) => m).map((m) => (
            <option key={m} value={m}>{String(m).padStart(2, "0")}</option>
          ))}
        </select>
      </div>

      {/* Botón Selector AM/PM */}
      <button
        type="button"
        onClick={() => emit(h12, min, !isPM)}
        className={`ml-1.5 px-1 py-1 text-xs font-bold rounded border transition-all w-12 @max-sm/schedule:ml-1 @max-sm/schedule:h-9 @max-sm/schedule:w-8 text-center cursor-pointer select-none active:scale-95
          ${isPM
            ? "bg-[#0B3F64]/10 border-[#0B3F64]/30 text-[#0B3F64] font-bold"
            : "bg-gray-100 border-gray-300 text-gray-500 font-bold"
          }`}
      >
        {isPM ? "PM" : "AM"}
      </button>
    </div>
  );
}
