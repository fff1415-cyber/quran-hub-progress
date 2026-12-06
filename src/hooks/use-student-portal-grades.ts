import { useEffect, useState } from "react";
import { fetchActiveCalendar, type AcademicCalendar } from "@/lib/academic-context";
import { decodeAuthTokenPayload, getToken } from "@/lib/auth-session";
import type { GradeSnapshot } from "@/lib/grade-outbox";
import { secureGradeSnapshot } from "@/lib/secure-data.functions";

const REFRESH_INTERVAL_MS = 30_000;

export function useStudentPortalGrades(enabled: boolean) {
  const token = enabled ? getToken() : null;
  const [data, setData] = useState<{
    token: string;
    calendar: AcademicCalendar;
    snapshot: GradeSnapshot;
  } | null>(null);
  const [failedToken, setFailedToken] = useState<string | null>(null);

  useEffect(() => {
    if (!token) return;
    const complexId = decodeAuthTokenPayload(token)?.complexId;
    let latest: GradeSnapshot | undefined;
    let cancelled = false;
    let inFlight = false;

    const refresh = async () => {
      if (cancelled || inFlight || getToken() !== token) return;
      inFlight = true;
      try {
        const [calendar, response] = await Promise.all([
          fetchActiveCalendar(),
          secureGradeSnapshot(token, latest?.cursor),
        ]);
        if (cancelled || getToken() !== token) return;
        if (response.protocol !== 1 || response.context_complex_id !== complexId)
          throw new Error("Invalid grades context");
        const snapshot = "unchanged" in response ? latest : response;
        if (
          !snapshot ||
          snapshot.cursor !== response.cursor ||
          !snapshot.value ||
          !snapshot.calendar_context.known ||
          snapshot.calendar_context.active_semester_id !== (calendar.semester?.id ?? null)
        ) {
          throw new Error("Grades and calendar do not match");
        }
        latest = snapshot;
        setData({ token, calendar, snapshot });
        setFailedToken(null);
      } catch {
        if (!cancelled && getToken() === token) setFailedToken(token);
      } finally {
        inFlight = false;
      }
    };

    const refreshVisible = () => {
      if (!document.hidden) void refresh();
    };
    void refresh();
    const interval = window.setInterval(refreshVisible, REFRESH_INTERVAL_MS);
    window.addEventListener("focus", refreshVisible);
    window.addEventListener("online", refreshVisible);
    document.addEventListener("visibilitychange", refreshVisible);
    return () => {
      cancelled = true;
      window.clearInterval(interval);
      window.removeEventListener("focus", refreshVisible);
      window.removeEventListener("online", refreshVisible);
      document.removeEventListener("visibilitychange", refreshVisible);
    };
  }, [token]);

  const confirmed = data?.token === token ? data : null;
  return {
    calendar: confirmed?.calendar ?? null,
    grades: confirmed?.snapshot.value ?? null,
    refreshFailed: token !== null && failedToken === token,
  };
}
