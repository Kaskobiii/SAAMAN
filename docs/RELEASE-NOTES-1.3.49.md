# SAAMAN 1.3.49 — Shortcuts, ACC coverage and window recovery

Download `SAAMAN.dll`, unload the previous DLL, and load this one in every connected EuroScope instance, including the sequencer and any proxy.

- **Approach shortcuts.** An ELTOK arrival cleared past the feeder keeps its assigned feeder time as a reference until it passes abeam. AMAN stops showing a gain or lose instruction for the skipped fix and uses the shortened route or observed track for the landing estimate when available.
- **Window recovery.** The timeline is brought back into view when the EuroScope radar area shrinks. For example, after moving EuroScope to a smaller monitor, enter `.saaman reset` to return AMAN to its default position and size.
- **ACC coverage.** ELTOK is included in ACC when `ESOS_3_CTR` is the only eligible center controller covering ESSA. Use **Restore automatic coverage** in the ACC feeders menu to return to automatic selection.
- **Shared handover.** `ESSA_E_APP` retains sequencer priority. A taking-over instance waits for runway configuration and fresh arrival tracks before replacing the current sequencer's publication.
- **Sequencing.** After a manual placement in the provisional sequence, the aircraft can respond to later traffic once the edit has been honored. A newly captured arrival can take an earlier eligible slot without displacing protected aircraft.
- **Guides.** The user and controller guides explain the phase thresholds, threshold-to-threshold arrival rates, wake separation, and how to interpret the spacing shown in NM.
