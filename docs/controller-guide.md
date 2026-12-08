# SAAMAN controller guide

## Start

Load the current DLL in every instance, with SAAMAN above TopSky. Select ESSA ARR/DEP, press **Sync EuroScope**, review the rate and press **Apply**. Check **LIVE**.

## Operating procedures

- **ACC acts on lose instructions.** Use speed control, vectoring or holding to absorb the delay before the feeder.
- **Gain is advisory:** a more direct routing may be useful when available.
- **STA-FF** is the assigned feeder crossing time. Use it as AMAN’s **EAT (Expected Approach Time)** for entry into TMA.

![AMAN feeder label examples: yellow delay number 2 means set 250 kt IAS for entry; red delay number 3 means set 230 kt IAS for entry](images/acc-entry-speeds.png)

AMAN accounts for **wind** in its predictions and **wake-turbulence categories** in its sequencing.

## Phases

| Phase | Meaning |
|---|---|
| Unstable | Provisional order and times. New tracks normally get 60 seconds of observation. |
| Stable | Within 15 minutes of the feeder. Earlier new arrivals or manual edits can still change the order. |
| Superstable | Within 4 minutes of the feeder or after verified feeder passage or TMA entry. The accepted order is protected from automatic reordering. |
| Frozen | About 3 minutes 30 seconds before landing, when both ETA and STA are within that window. The assigned slot is protected. |
| Landed | Landing confirmed. |

## ACC: gain and lose time

![Radar tag close-ups: SAS123 has L03, three minutes to lose; FIN456 has G02, two minutes to gain](images/acc-read-label.png)

## ACC: vectors

![A curved vector before ELTOK: SAS123 shows L03 outbound and L00 when turning towards the feeder](images/acc-l03-example.png)

At **L00**, turn towards the feeder; the turn absorbs the last seconds.

**The final sequence is your decision.** Click two aircraft on your feeder to swap them; their assigned times and lose/gain instructions update.

## ACC: holding

![SAS456 holding at ELTOK with L05](images/acc-holding-example.png)

Set **TopSky HOLD** at the feeder. Monitor the instruction, leave towards TMA at **L00**, and clear HOLD. Keep the assigned slot; do not repeatedly Recompute during the hold.

## APP: landing sequence

![Runway 19L landing order with SAS123 followed by RYR782](images/app-sequence-example.png)

AMAN suggests a landing sequence from the remaining STAR or approach distance. It uses aircraft-type performance speeds where available and observed groundspeed on short final. **The landing sequence remains your responsibility.** In **Runway**, click two aircraft to swap them or drag one to the insertion arrow.

After a direct to base or final, check the live landing ETA in **Information**. Once AMAN detects that the aircraft will bypass the feeder, it clears the gain or lose instruction. **STA-FF** remains available for reference until the aircraft crosses or passes abeam. Use **Recompute** if the updated estimate still needs to be reflected in the assigned slot.

## Advanced

**Views**

**ACC** shows your covered feeders; **ARR-W** shows ELTOK for ESSA_W_APP. **Runway** and **FLOW** show all traffic. The red line is **NOW**; later times are above it.

**Runway configuration**

Click the arrival/departure runway box in the header. **Sync EuroScope** fills in your current ESSA ARR/DEP selections. Changing the runway pair preselects a suggested rate; adjust it if needed and press **Apply** to share the runway configuration and rate together. Use the time slider to apply now or up to 60 minutes ahead. **Cancel planned changes** removes a pending change.

**Rate configuration**

Click the rate box in the header, adjust the arrival-rate slider, choose when the change takes effect and press **Apply**. The rate sets the minimum time between scheduled runway threshold crossings. AMAN uses a larger interval where required by ICAO wake spacing. The displayed NM uses a 140 kt reference speed adjusted for runway wind.

**Traffic modes**

The rate box shows **LOW**, **MED** or **HIGH** for each runway. LOW assumes the shortest feasible approach and refreshes eligible Stable times up to Superstable. MED uses the current arrival route; HIGH adds the configured downwind extension before TMA entry. Inside TMA, the current approach route takes priority. A quiet secondary runway can use LOW independently. Directs and approach clearances take priority. Manual targets and holding slots remain protected.

Authorised users can change the automatic-mode setting and High downwind extension in supervision. The default extension is 4 NM of downwind, about 8 NM extra track.

**Aircraft submenu — right-click a callsign**

| Button | Use |
|---|---|
| Information | Current and assigned times; **STA-FF** is the assigned feeder time. |
| Recompute | Accept a fresh estimate after a meaningful direct or approach change. |
| Refresh delay | Update the instruction while retaining the assigned plan. |
| Change Runway | Assign this aircraft another runway, including the departure runway. |
| Arrival route | Select the arrival profile and recompute. |
| Insert arrival | Place an aircraft before or after another. |
| Change ETA-FF | Enter a feeder estimate manually. |
| Maximum delay | Flag an instruction exceeding your selected limit. |
| De-sequence | Remove temporarily; return it through **Desequenced → Resume**. |
| Missed approach | Remove from the landing sequence for a go-around. |
| Mark landed / Remove | Correct landing status or remove the entry. |

**Other menus**

| Menu | Use |
|---|---|
| Empty timeline → Manually add flight | Add an aircraft without a flight plan. |
| Runway timeline → Insert gap / Insert closure | Reserve an interval. Drag the block or its edges to adjust it. |
| Missed Approach → aircraft → Reinsert on | Choose **TEB, BALVI, ERXEC or OBCIV** for reinsertion. |
| Coordinations | Send a listed message; **Acknowledge** closes incoming messages. |
| Errors | Read diagnostics and version warnings. |
| MAESTRO | Connection settings and ACC feeder coverage. |

ESSA_E_APP has sequencer priority, followed by ESSA_FMP. Shared updates continue with AMAN closed. Supervision and recording are available to authorised users through `.saaman supervisor`.

Illustrations use real ESSA geography and holding geometry, with example traffic and vectors. All times UTC.
