"use client";

import { useMutation } from "convex/react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { api } from "@/convex/_generated/api";
import type { Doc } from "@/convex/_generated/dataModel";
import { userMessage } from "@/lib/errors";
import {
  formatDate,
  formatDuration,
  minutesToTime,
  timeToMinutes,
} from "@/lib/format";
import {
  endShiftAt,
  shiftElapsedMinutes,
  shiftEndMode,
} from "@/lib/live-entries";

// The in-progress shift, with a live elapsed timer and one-tap End. A shift
// that started a day or more ago asks for its end time instead (R3-05).
export function ActiveShiftCard({ shift }: { shift: Doc<"shifts"> }) {
  const end = useMutation(api.shifts.end);
  const [now, setNow] = useState(() => new Date());
  const [endTime, setEndTime] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(id);
  }, []);

  const mode = shiftEndMode(shift, now);
  const elapsed = shiftElapsedMinutes(shift, now);

  async function finish(endMinutes: number) {
    setBusy(true);
    try {
      await end({ id: shift._id, endMinutes });
      toast.success("Shift ended");
    } catch (err) {
      toast.error(userMessage(err, "Failed to end shift"));
    } finally {
      setBusy(false);
    }
  }

  // Decide again at the click: the displayed mode can be up to 30 s old.
  function finishNow() {
    const at = new Date();
    const decision = endShiftAt(shift, at);
    if (decision.mode === "ask") {
      setNow(at);
      toast.info("This shift has run a full day. Enter the time it ended.");
      return;
    }
    return finish(decision.endMinutes);
  }

  function finishAtTime() {
    const minutes = timeToMinutes(endTime);
    if (minutes === null) {
      toast.error("Enter the time the shift ended.");
      return;
    }
    return finish(minutes);
  }

  return (
    <Card className="border-primary/40 bg-primary/5">
      <CardContent className="flex flex-wrap items-center justify-between gap-3 py-4">
        <div>
          <p className="font-medium">Shift in progress</p>
          {mode === "now" ? (
            <p className="text-muted-foreground text-sm tabular-nums">
              Started {minutesToTime(shift.startMinutes)} ·{" "}
              {formatDuration(elapsed)} elapsed
            </p>
          ) : (
            <p className="text-muted-foreground text-sm tabular-nums">
              Started {minutesToTime(shift.startMinutes)} on{" "}
              {formatDate(shift.date)} · enter the time it ended
            </p>
          )}
        </div>
        {mode === "now" ? (
          <Button onClick={finishNow} disabled={busy}>
            {busy ? "Saving…" : "End shift"}
          </Button>
        ) : (
          <div className="flex items-end gap-2">
            <Input
              type="time"
              aria-label="End time"
              className="w-32"
              value={endTime}
              onChange={(e) => setEndTime(e.target.value)}
            />
            <Button onClick={finishAtTime} disabled={busy}>
              {busy ? "Saving…" : "End shift"}
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
