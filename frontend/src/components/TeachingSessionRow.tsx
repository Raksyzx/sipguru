import { useId } from "react";
import type { TeachingSession } from "../types/teachingSession";

export function formatSessionTime(value: string): string {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Jakarta", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
  }).format(new Date(value));
}

interface Props {
  session: TeachingSession;
  now: number;
  busy: boolean;
  disabled?: boolean;
  onCheckout: (session: TeachingSession) => void;
}

export function TeachingSessionRow({ session, now, busy, disabled = false, onCheckout }: Props) {
  const hintId = useId();
  const completed = session.checkout_time !== null;
  const available = Date.parse(session.checkout_available_at);
  const canCheckout = !completed && Number.isFinite(available) && now >= available;
  const date = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Jakarta" }).format(new Date(session.checkin_time));
  const minutes = session.teaching_duration_minutes ?? session.duration_minutes;

  return (
    <div className="flex items-center justify-between gap-3 rounded-xl border border-emerald-200 bg-emerald-50/70 p-3 dark:border-emerald-900 dark:bg-emerald-950/20" data-teaching-session={session.attendance_log_id}>
      <div className="min-w-0 flex-1 break-words">
        <p className="text-xs font-semibold text-gray-900 dark:text-white sm:text-sm">{session.grade_name} - {session.subject_name}</p>
        <p className="mt-1 text-xs text-gray-600 dark:text-gray-400">{session.start_time.slice(0, 5)} – {session.end_time.slice(0, 5)} • {session.room_name || "Ruangan TBA"}</p>
        <p className="mt-1 text-xs text-emerald-800 dark:text-emerald-300">Scan masuk: {formatSessionTime(session.checkin_time)} WIB • {date}</p>
        {completed ? (
          <p className="mt-1 text-xs text-gray-600 dark:text-gray-300">Keluar: {formatSessionTime(session.checkout_time!)} WIB • {minutes === null ? "Durasi belum tersedia" : `${minutes} menit`}</p>
        ) : (
          <p id={hintId} className="mt-1 text-xs text-gray-600 dark:text-gray-300">
            {canCheckout ? "Belum keluar" : Number.isFinite(available) ? `Sedang mengajar • Aktif mulai ${formatSessionTime(session.checkout_available_at)} WIB` : "Waktu keluar tidak tersedia. Muat ulang sesi."}
          </p>
        )}
      </div>
      {completed ? (
        <span className="shrink-0 rounded-lg bg-gray-200 px-3 py-2 text-xs font-medium text-gray-700 dark:bg-stone-700 dark:text-gray-200">Selesai</span>
      ) : (
        <button
          type="button"
          disabled={!canCheckout || busy || disabled}
          aria-busy={busy}
          aria-describedby={hintId}
          aria-label={`Keluar dari ${session.grade_name} - ${session.subject_name}`}
          onClick={() => onCheckout(session)}
          className="min-h-11 shrink-0 rounded-lg bg-emerald-700 px-3 py-2 text-xs font-semibold text-white transition-colors hover:bg-emerald-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:bg-gray-200 disabled:text-gray-600 dark:disabled:bg-stone-700 dark:disabled:text-gray-300"
        >
          {busy ? "Menyimpan…" : "Keluar"}
        </button>
      )}
    </div>
  );
}
