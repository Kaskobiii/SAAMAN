// Independent implementation of the documented MAESTRO data model.
// All absolute times are Unix milliseconds internally; route EET inputs are seconds.
import {initialProfileHandover,type InitialProfile} from './maestro-initial-profile'
import {motionTiming,type MotionTiming} from './maestro-motion-timing'
import {liveFlightLifecycle,type LiveEditRetirement} from './maestro-live-lifecycle'
import {retainHandoverClearances,type ClearanceContinuity} from './maestro-telemetry-continuity'
import {updateTrafficModes,type RunwayTrafficMode,type TrafficDemandFlight} from './maestro-traffic-modes'
import {trafficProfilePrediction,type TrafficProfileAssumption} from './maestro-traffic-profile'
import {feederDelivery,type FeederDelivery} from './maestro-feeder-delivery'
import {manualReservationLifecycle,pruneExpiredManualEdits,type ManualRetirement} from './maestro-manual-reservations'
import {aircraftType,performanceAt,PERFORMANCE_SOURCE} from './maestro-aircraft-performance'
import { finalPosition, headingDifference, bearingBetween, vectoringSeconds, vectoringDistance, type GeoPoint, type RunwayGeometry } from './maestro-geometry'
import {starPrediction,iasToTas,STAR_RUNWAYS,STAR_FEEDERS,distanceNm} from './maestro-star-prediction'
import {arrivalTrajectory,feederTrajectory,type TrajectoryResult} from './maestro-trajectory'
import {observedFeeder,arrivalRoute,retainedFeederPassages,type FeederPassage} from './maestro-arrival-route'
import {predictLanding,type LandingPrediction} from './maestro-landing-prediction'
import {manualArrivalProfile} from './maestro-arrival-profile'
import {timingEvidence,type TimingEvidence} from './maestro-timing-evidence'
import {goAroundObservation,type GoAroundCandidate,usableRecoveryApproach,recoveryEntryPrediction,RECOVERY_IAFS,type RecoveryEntry,type RecoveryRoute} from './maestro-recovery'
import {validateCoordinations,type CoordinationMessage} from './maestro-coordination'
import {normalizeTopSkySpeed} from './maestro-assigned-speed'
export const FEEDERS = [
    { name: 'NILUG', id: 'N', airport: 'ESSA', fixes: ['NILUG'] },
    { name: 'XILAN', id: 'X', airport: 'ESSA', fixes: ['XILAN'] },
    { name: 'ELTOK', id: 'E', airport: 'ESSA', fixes: ['ELTOK'] },
    { name: 'VACRA', id: 'V', airport: 'ESSA', fixes: ['VACRA'] },
    { name: 'TRS', id: 'T', airport: 'ESSB', fixes: ['TRS'] },
    { name: 'ALOLA TINKA XILAN', id: 'T', airport: 'ESSB', fixes: ['ALOLA', 'TINKA', 'XILAN'] },
    { name: 'ARS HMR', id: 'A', airport: 'ESSB', fixes: ['ARS', 'HMR'] },
] as const
export const RUNWAYS = ['ESSA/01L', 'ESSA/01R', 'ESSA/08', 'ESSA/19L', 'ESSA/19R', 'ESSA/26', 'ESSB/12', 'ESSB/30']
export const STATE_NAMES = ['UNSTABLE', 'STABLE', 'SUPERSTABLE', 'FROZEN', 'LANDED'] as const
export const STATE_COLORS = ['#16417c', '#96d796', '#ffffff', '#40e0d0', '#dc7daf']
export const STABLE_MINUTES=15
export const SUPERSTABLE_MINUTES=4
export interface EngineConfig {
    automaticTrafficModes?:boolean
    trafficHighDownwindNm?:number
    timingModel?:'euroscope-buffer'|'performance'
    euroscopeSuperstableBufferMinutes?:number
    euroscopeBufferMinutes?:number
    euroscopeHighSpeedBufferMinutes?:number
    coordinations?:CoordinationMessage[]
    performanceModel?:'euroscope'|'openap'
    displayPreferences?:{labels:{type:boolean;feeder:boolean;totalDelay:boolean;currentDelay:boolean;runway:boolean};panels:{winds:boolean;rates:boolean;tracks:boolean}}
    predictionMode?:'star'|'euroscope'
    starDistanceMethod?:'vectors'|'ese'|'shortest'
    starApproachSpeed?:number;starBaseSpeed?:number;starFinalNm?:number;starBaseNm?:number;starEntryAltitude?:number;starDescentRate?:number;starCruiseSpeed?:number;starClimbRate?:number
    active: string[]
    departureRunway?: string
    rates: Record<string, number>
    stableMinutes: number
    superStableMinutes: number
    frozenMinutes: number
    unstableSeconds: number
    minimumNewSeconds: number
    landingSpeedKnots: number
    surfaceWindDirection: number
    surfaceWindSpeed: number
    surfaceWindAuto?: boolean
    stableBufferMinutes?: number
    superStableBufferMinutes?: number
    defaultFeederMinutes?: number
    maxFinalNm?: number
    vectoringMode?: number
    finalLengths?: Record<string,number>
    delayPaths?: { airport:string; runways:string[]; feeders:string[]; points:string[] }[]
    slots: { id: string; runway: string; begin: number; end: number; kind?:'closure'|'gap' }[]
    pending?: { at: number; active: string[]; rates: Record<string, number>; departureRunway?:string; applyRate?:boolean }
    pendingRate?: {at:number;seconds:number}
    manualFlights?: { callsign:string; runway:string; aircraft:string; wake:string; feeder:string; eta:number;departure?:string;feederEta?:number }[]
}
export const DEFAULT_CONFIG: EngineConfig = {
    timingModel:'euroscope-buffer',euroscopeBufferMinutes:2,euroscopeSuperstableBufferMinutes:1,euroscopeHighSpeedBufferMinutes:6,
    performanceModel:'euroscope',
    automaticTrafficModes:true,trafficHighDownwindNm:4,
    predictionMode:'star',starDistanceMethod:'vectors',starApproachSpeed:250,starBaseSpeed:180,starFinalNm:10,starBaseNm:20,starEntryAltitude:18000,starDescentRate:1800,starCruiseSpeed:450,starClimbRate:1800,
    active: ['ESSA/19R'], departureRunway:'ESSA/26',
    rates: Object.fromEntries(RUNWAYS.map(r => [r, r.startsWith('ESSB/') ? 142 : 95])),
    stableMinutes: STABLE_MINUTES, superStableMinutes: SUPERSTABLE_MINUTES, frozenMinutes: 3.5, unstableSeconds: 60,
    minimumNewSeconds: 600, slots: [],
    landingSpeedKnots: 140, surfaceWindDirection: 0, surfaceWindSpeed: 0,
    surfaceWindAuto:true, stableBufferMinutes:5, superStableBufferMinutes:5, defaultFeederMinutes:15, maxFinalNm:15, vectoringMode:1,
    finalLengths:Object.fromEntries(RUNWAYS.map(r=>[r,r==='ESSA/01R'?14:10])), delayPaths:[],
    manualFlights: [],
}
export interface RoutePrediction { name: string; seconds: number; latitude?:number; longitude?:number }
export interface TelemetryFlight {
    clearanceContinuity?:ClearanceContinuity
    topskyMissedApproach?:boolean
    topskyHoldingPoint?:string
    topskyHighSpeed?:boolean
    callsign: string; aircraft: string; wake: string; departure: string; arrival: string; runway: string
    route: RoutePrediction[]; landingSeconds: number; distanceNm: number; groundspeed: number; altitude: number
    speedDataValid?:boolean;dataWarnings?:string[]
    star?:string;routeText?:string;verticalSpeed?:number;assignedSpeed?:number;assignedMach?:number;arrivalProfile?:string;finalAltitude?:number;clearedAltitude?:number
    heading?: number; assignedHeading?: number; direct?: string; routeProblem?: string
    latitude?:number; longitude?:number; threshold?:RunwayGeometry
    positionAgeSeconds?:number; calculatedRouteIndex?:number
}
export interface Telemetry { source: string; timestamp: number; flights: TelemetryFlight[];terminatedCallsigns?:string[];knownFlights?:Pick<TelemetryFlight,'callsign'|'aircraft'|'wake'|'departure'|'arrival'|'runway'>[]; simulation?:boolean; winds?:Record<string,{direction:number;speed:number;timestamp:number}>; runways?:Record<string,RunwayGeometry>; activeRunways?:{arrivals:string[];departures:string[]} }
export interface FlightEdit {
    orderExplicit?:boolean
    sequenceEditVersion?:2
    sequenceAt?:number
    recoveryEntry?:RecoveryEntry
    refreshDelayAt?:number
    releaseDelayAt?:number
    etaFfOverride?:number
    maximumDelayMinutes?:number
    runwayAssignment?:string
    arrivalProfile?:string
    runway?: string; mode?: 'sequenced' | 'desequenced' | 'removed' | 'missed'
    slotBefore?: number; slotAfter?: number; order?: number; recomputeAt?: number; changedAt?: number
    closurePosition?:{id:string;side:'before'|'after'}
    target?: number
    targetKind?:'time'|'sequence'
    orderGroup?:string
    // Legacy swaps copied absolute times; new swaps exchange order only.
    swapAt?:number
    requeueAt?:number
    landedAt?:number
}
export interface AutomaticCorrection {id:string;callsign:string;at:number;kind:'route-timing'|'speed-flag';detail:string}
export function appendAutomaticCorrection(events:AutomaticCorrection[],event:AutomaticCorrection){
    if(events.some(item=>item.id===event.id))return
    events.push(event)
    if(events.length>50)events.splice(0,events.length-50)
}
interface RouteTimingPair {eta:number;etaFf:number;rawEta?:number;rawEtaFf?:number;feederUnavailable?:boolean}
interface RouteTimingGuard {
    trusted?:RouteTimingPair
    episode?:{id:string;signature:string;since:number;candidateSince?:number;candidateEta?:number;candidateEtaFf?:number;lastSample?:string;samples:number;retainedNotified?:boolean}
}
function trafficRouteSignature(p:TelemetryFlight){
    let hash=2166136261
    const route=JSON.stringify([p.arrival,p.runway,p.direct??'',p.assignedHeading??0,p.route.map(q=>[q.name,q.latitude??null,q.longitude??null])])
    for(let i=0;i<route.length;i++)hash=Math.imul(hash^route.charCodeAt(i),16777619)
    return 'fnv1a32:'+(hash>>>0).toString(16).padStart(8,'0')
}
const ROUTE_JUMP_ISSUE='Route ETA jumped by more than 10 minutes; review route and Recompute'
const LANDING_TIMING_JUMP_MS=600000
const FEEDER_TIMING_JUMP_MS=240000
interface RouteTimingGuardResult {
    state?:RouteTimingGuard;quarantined:boolean;pair:RouteTimingPair;legacyCleared:boolean
    accepted:boolean;landingChanged?:boolean;event?:AutomaticCorrection
}
function guardRouteTiming(p:TelemetryFlight,old:EngineFlight|undefined,pair:RouteTimingPair,method:LandingPrediction['method']|undefined,now:number,
    options:{reset:boolean;transition:boolean;held:boolean;holding:boolean;available:boolean;enabled:boolean;checkFeeder:boolean;feederEvidence:boolean}):RouteTimingGuardResult{
    const valid=(v:RouteTimingPair|undefined)=>!!v&&Number.isFinite(v.eta)&&Number.isFinite(v.etaFf)&&(v.feederUnavailable===true||v.etaFf<=v.eta)
    const legacy=old?.issue===ROUTE_JUMP_ISSUE
    const identity=old?.arrival===p.arrival&&old.departure===p.departure
    const retained=identity?old?.routeTimingGuard:undefined
    const seed=old&&identity?{eta:legacy?old.lastTrustedEta:old.liveBufferedEta??old.lastTrustedEta??old.eta,
        etaFf:old.liveBufferedEtaFf??old.etaFf,rawEta:old.liveEuroscopeEta,rawEtaFf:old.liveEuroscopeEtaFf,
        ...(old.feederEtaAvailable===false?{feederUnavailable:true}:{})}:undefined
    let trusted=valid(retained?.trusted)?{...retained!.trusted!}:valid(seed)?seed!:undefined
    const fresh=(p.positionAgeSeconds??0)<=15&&p.groundspeed>=60&&p.speedDataValid!==false&&options.available&&valid(pair)
    if(!options.enabled)return {quarantined:false,pair,legacyCleared:false,accepted:false}
    if(options.held)return {state:retained??(trusted?{trusted}:undefined),quarantined:!!retained?.episode,pair:trusted??pair,
        legacyCleared:false,accepted:false}
    if(options.reset||!old||!identity){
        return {state:fresh?{trusted:{...pair}}:retained,quarantined:false,pair,legacyCleared:false,accepted:false}
    }
    // Explicit runway changes and the separately confirmed initial profile
    // handover are not unexplained raw-route discontinuities.
    const positioned=Number.isFinite(p.latitude)&&Number.isFinite(p.longitude)
    const landingShift=trusted?pair.eta-trusted.eta:0
    const feederShift=trusted?pair.etaFf-trusted.etaFf:0
    // A positionless source may legitimately replace a coarse route estimate
    // with its first usable one. Keep the existing late-FLEG protection there.
    const landingJump=landingShift>LANDING_TIMING_JUMP_MS||positioned&&landingShift<-LANDING_TIMING_JUMP_MS
    const feederJump=positioned&&options.checkFeeder&&!trusted?.feederUnavailable&&!options.holding&&Math.abs(feederShift)>FEEDER_TIMING_JUMP_MS&&
        Math.abs(feederShift-landingShift)>FEEDER_TIMING_JUMP_MS
    const jump=landingJump||feederJump
    if(options.transition&&fresh&&!options.held){
        const id=retained?.episode?.id??`route:${p.callsign}:${old.firstSeen}:${now}`
        return {state:{trusted:{...pair}},quarantined:false,pair,legacyCleared:legacy,accepted:true,
            event:jump||legacy?{id,callsign:p.callsign,at:now,kind:'route-timing' as const,detail:'Route timing updated automatically after a confirmed approach or aircraft-profile change'}:undefined}
    }
    if(!jump&&!legacy){
        return {state:fresh?{trusted:{...pair}}:retained,quarantined:false,pair,legacyCleared:false,accepted:false}
    }
    const signature=JSON.stringify([p.arrival,p.runway,p.direct??'',p.assignedHeading??0,p.route.filter(q=>q.seconds>=0).map(q=>q.name)])
    const prior=retained?.episode
    const episode:NonNullable<RouteTimingGuard['episode']>=prior&&prior.signature===signature?{...prior}:{id:prior?.id??`route:${p.callsign}:${old.firstSeen}:${now}`,signature,since:now,samples:0,retainedNotified:prior?.retainedNotified}
    // A restored FLEG can persist indefinitely. Raw EETs and a model over
    // already-consumed STAR points do not prove the longer route was cleared.
    const direct=old.landingPrediction?.directClearance
    const shortcut=direct&&direct.runway===`${p.arrival}/${p.runway}`&&now-direct.at<=600000&&(!p.direct||p.direct===direct.point)
    const consumed=new Set(old.amanRoute?.slice(0,old.amanRoutePassed??0).map(q=>q.name)??[])
    const restored=p.route.some(q=>consumed.has(q.name)&&q.seconds>=0)
    const independent=['aircraft-profile','vector-position','final-position','recovery-iaf'].includes(method??'')&&
        (!(shortcut||restored)||method==='vector-position'||method==='final-position'||method==='recovery-iaf')
    const sample=JSON.stringify([p.latitude,p.longitude,p.altitude])
    const corroborated=fresh&&positioned&&!options.holding&&
        (!landingJump&&!legacy||independent)&&(!feederJump||options.feederEvidence&&!restored)
    if(corroborated){
        const consistent=episode.candidateSince!==undefined&&episode.candidateEta!==undefined&&
            Math.abs(pair.eta-episode.candidateEta)<=60000&&
            (!options.checkFeeder||episode.candidateEtaFf!==undefined&&Math.abs(pair.etaFf-episode.candidateEtaFf)<=60000)
        episode.candidateSince=consistent?episode.candidateSince:now
        episode.candidateEta=pair.eta
        episode.candidateEtaFf=pair.etaFf
        if(!consistent){episode.samples=0;episode.lastSample=undefined}
        if(episode.lastSample!==sample){episode.samples++;episode.lastSample=sample}
        if(episode.samples>=2&&now-episode.candidateSince!>=15000){
            return {state:{trusted:{...pair}},quarantined:false,pair,legacyCleared:legacy,accepted:true,landingChanged:landingJump||legacy,
                event:{id:episode.id+':confirmed',callsign:p.callsign,at:now,kind:'route-timing' as const,detail:'Route timing corrected automatically from confirmed aircraft position and performance'}}
        }
    }else{episode.candidateSince=undefined;episode.candidateEta=undefined;episode.candidateEtaFf=undefined;episode.samples=0;episode.lastSample=undefined}
    // Older versions may already have discarded their pre-error slot. Never
    // invent replacement timing when that checkpoint has no usable history.
    const usableRetained=valid(trusted)&&trusted!.eta>=now-60000
    const legacyCleared=legacy&&usableRetained
    const quarantined=jump||legacy&&!usableRetained
    const heldPair=valid(trusted)?{...trusted!,...(options.holding?{etaFf:pair.etaFf,rawEtaFf:pair.rawEtaFf}:{})}:pair
    return {state:{trusted,episode},quarantined,pair:quarantined?heldPair:pair,legacyCleared,accepted:false,
        event:(quarantined||legacyCleared)&&usableRetained&&fresh&&!episode.retainedNotified?{id:episode.id+':retained',callsign:p.callsign,at:now,kind:'route-timing' as const,detail:'Unexpected route ETA jump ignored; previous timing retained automatically'}:undefined}
}
export interface EngineFlight extends TelemetryFlight {
    trafficNeutralEta?:number
    trafficNeutralPrediction?:LandingPrediction
    trafficNeutralGuard?:RouteTimingGuard
    trafficRouteOverride?:{signature:string;at:number}
    trafficProfile?:TrafficProfileAssumption
    routeTimingGuard?:RouteTimingGuard
    routeTimingQuarantined?:boolean
    retiredSwapAt?:number
    tmaEntryAccepted?:boolean
    landingStopped?:boolean
    recoveryRoute?:RecoveryRoute
    landingEtaAvailable?:boolean
    recoveryStartedAt?:number
    recoveryManualSlot?:boolean
    releasedDelayAt?:number
    amanRoute?:RoutePrediction[];amanRoutePassed?:number;bufferedFeederVerified?:boolean
    runwayTransition?:{from:string;to:string;order:number;pending:boolean}
    euroscopeBaseline?:{at:number;runway?:string;direct?:string;eta:number;etaFf:number;rawEta?:number;rawEtaFf?:number;feederBuffered?:boolean;bufferMinutes:number;feederBufferMinutes?:number;groundspeed?:number;arrivalProfile?:string;landingReference?:LandingPrediction['reference'];landingMethod?:LandingPrediction['method']}
    liveEuroscopeEta?:number;liveBufferedEta?:number;liveEuroscopeEtaFf?:number;liveBufferedEtaFf?:number
    landingPrediction?:LandingPrediction
    initialTimingEvidence?:TimingEvidence
    secondaryRunwayAccepted?:boolean
    runwayAvailableFrom?:number
    sdkRunwayExplicit?:boolean
    initialSta?:number;initialStaFf?:number;originalAssignedSta?:number
    refreshedDelayAt?:number;maximumDelayExceeded?:boolean
    trajectory?:TrajectoryResult
    guidance?:{point:string;predicted:number;scheduled:number;reference:number;instructionSeconds:number;policy:string;constraints:string[];earliestPlanningTime:number;validUntil:number;absorption?:{mode:'none'|'gain'|'speed-or-vectors'|'holding';maxIas?:number}}
    closurePosition?:FlightEdit['closurePosition']
    firstSeen: number; lastSeen: number; initialEta: number; initialEtaFf?:number; eta: number; etaFf: number; sta: number; staFf: number
    feeder: string; feederId: string; ff: string; passedFeeder: boolean; state: number; mode: string
    delay: number; totalDelay: number; order: number; lost: boolean; issue: string; minimumArrival: number
    minimumArrivalSource?:'new'|'resume'
    tmaAssignment?:{at:number;sta:number;instruction:number}
    slotBefore: number; slotAfter: number; recomputedAt: number
    lastTrustedEta: number
    closureDelayMs?:number
    groundCandidateSince?:number
    landingRunway?:string
    landingDetection?:'manual'|'surface'|'simulator-removal'|'termination'
    missedRecovery?:boolean
    goAroundCandidate?:GoAroundCandidate
    wakeDelayMs?:number
    rateDelayMs?:number
    feederDelayMs?:number
    feederDistanceNm?:number
    line0Suppressed?:boolean
    feederGuidanceBypassed?:boolean
    tmaTiming?:{delay:number;rateSeconds:number;instructionSource?:'manual'|'constraint'|'none';referenceSta?:number;referenceDelay?:number;referenceSource?:'manual'|'constraint'|'none'}
    separation?:{leader:string;wakeNm:number;wakeSeconds:number;rateSeconds:number;scheduledSeconds:number}
    spacingActive?:boolean
    planningDelaySeconds?:number
    committedSta?:number
    // Automatic scheduling follows sustained ETA changes, rather than the
    // absolute landing slot saved when the aircraft became Superstable.
    initialProfile?:InitialProfile
    motionTiming?:MotionTiming
    feederDelivery?:FeederDelivery
    feederEtaAvailable?:boolean
    feederGuidanceAvailable?:boolean
    feederObservationSource?:string
    planningEta?:number
    stableTiming?:{at:number;baselineAt:number;runway:string;ff:string;eta:number;etaFf:number}
    planningEtaCandidate?:{eta:number;since:number}
    stableForecastCandidate?:{eta:number;etaFf:number;since:number}
    sequenceCorrectionCandidate?:{leader:string;since:number}
    editTracking?:boolean;appliedOrder?:number;appliedTarget?:number;appliedChangedAt?:number;appliedOrderGroup?:string
    aircraftPerformance?:{type:string;status:'matched'|'missing'|'ambiguous';nominalIas?:number;descentFpm?:number;blobSha:string;provider?:string;profileType?:string;match?:string;gainEligible?:boolean;vmo?:number;mmo?:number}
    gainCapacitySeconds?:number
    automaticGainSeconds?:number
    runwayDelay?:number
    reorderTiming?:{eta:number;scheduled:number;delay:number}
    spacingConflict?: boolean
    predictionSource?: 'route' | 'vectoring' | 'delaypath' | 'star-distance' | 'vector-profile' | 'final-position' | 'unavailable'
    distanceProfile?:{id:string;procedure:string;runway:string;method:string;fullNm:number;remainingNm:number;beforeFeederNm:number;sourceRange:string;shortcut:boolean;workbookSha256:string}
    euroscopeRunway?:string
    runwaySource?:'manual'|'filed'|'active'
    vectorCandidateSince?:number
    vectorDetection?:'final'|'heading'|'off-route'
    scheduledBeforeLanding?:number
    originalLandingSeconds?:number
    finalAlongNm?:number
    planKey?:string
}
export interface EngineSnapshot { retiredLiveEdits?:Record<string,LiveEditRetirement>; trafficModes?:Record<string,RunwayTrafficMode>; automaticCorrections?:AutomaticCorrection[];transientFlights?:Record<string,EngineFlight>; feederPassages?:Record<string,FeederPassage>; retiredManualFlights?:Record<string,ManualRetirement>; timestamp: number; source: string; simulation?:boolean; flights: EngineFlight[];terminatedCallsigns?:string[];knownFlights?:Pick<TelemetryFlight,'callsign'|'aircraft'|'wake'|'departure'|'arrival'|'runway'>[]; diagnostics: string[]; slotsKey?: string; wind?:{direction:number;speed:number;auto:boolean}; winds?:Telemetry['winds']; landings?:{callsign:string;runway:string;time:number}[];grounded?:Record<string,number>;observedCallsigns?:string[];runways?:Telemetry['runways'];activeRunways?:Telemetry['activeRunways'];unlistedTelemetry?:TelemetryFlight[] }
const ms = (seconds: number) => seconds * 1000

export function validateConfig(value: any): EngineConfig {
    if (!value || !Array.isArray(value.active) || !value.active.length || value.active.length > 8 ||
        value.active.some((r: string) => !RUNWAYS.includes(r)) || new Set(value.active).size !== value.active.length)
        throw new Error('Select at least one valid arrival runway')
    const essa=value.active.filter((r:string)=>r.startsWith('ESSA/'))
    const active=value.active.filter((r:string)=>!r.startsWith('ESSA/')||r===essa[0])
    const departureRunway=value.departureRunway??essa[1]??DEFAULT_CONFIG.departureRunway
    if(!RUNWAYS.includes(departureRunway)||!departureRunway.startsWith('ESSA/'))throw new Error('Select a valid departure runway')
    const rates: Record<string, number> = {}
    for (const r of RUNWAYS) {
        const rate = value.rates?.[r]
        if (!Number.isFinite(rate) || rate < 60 || rate > 600) throw new Error('Arrival rates must be 6-60 aircraft per hour (60-600 seconds)')
        rates[r] = rate
    }
    for (const key of ['stableMinutes', 'superStableMinutes', 'frozenMinutes', 'unstableSeconds', 'minimumNewSeconds'])
        if (!Number.isFinite(value[key]) || value[key] < 0 || value[key] > 3600) throw new Error('Invalid state threshold')
    if (value.superStableMinutes > value.stableMinutes) throw new Error('Superstable must be inside the stable horizon')
    if (!Array.isArray(value.slots) || value.slots.length > 100) throw new Error('Invalid slots')
    const slots = value.slots.map((s: any) => {
        if (!s || typeof s.id !== 'string' || s.id.length > 60 || !RUNWAYS.includes(s.runway) ||
            !Number.isFinite(s.begin) || !Number.isFinite(s.end) || s.end <= s.begin || s.end - s.begin > 86400000)
            throw new Error('Invalid runway slot')
        if(s.kind!==undefined&&!['closure','gap'].includes(s.kind))throw new Error('Invalid runway interval kind')
        return { id: s.id, runway: s.runway, begin: s.begin, end: s.end,kind:s.kind }
    })
    const landingSpeedKnots = value.landingSpeedKnots ?? 140
    const surfaceWindDirection = value.surfaceWindDirection ?? 0
    const surfaceWindSpeed = value.surfaceWindSpeed ?? 0
    if (!Number.isFinite(landingSpeedKnots) || landingSpeedKnots < 50 || landingSpeedKnots > 200 ||
        !Number.isFinite(surfaceWindDirection) || surfaceWindDirection < 0 || surfaceWindDirection > 360 ||
        !Number.isFinite(surfaceWindSpeed) || surfaceWindSpeed < 0 || surfaceWindSpeed > 100) throw new Error('Invalid wind or landing speed')
    let pending: EngineConfig['pending']
    if (value.pending) {
        if(value.pending.applyRate!==undefined&&typeof value.pending.applyRate!=='boolean')throw new Error('Invalid runway rate flag')
        if (!Number.isFinite(value.pending.at) || value.pending.at < 0) throw new Error('Invalid runway change time')
        const next = validateConfig({ ...value, pending: undefined, active: value.pending.active, rates: value.pending.rates, departureRunway:value.pending.departureRunway??departureRunway })
        pending = { at: value.pending.at, active: next.active, rates: next.rates, departureRunway:next.departureRunway,applyRate:value.pending.applyRate!==false }
    }
    let pendingRate:EngineConfig['pendingRate']
    if(value.pendingRate){
        if(!Number.isFinite(value.pendingRate.at)||value.pendingRate.at<0||!Number.isFinite(value.pendingRate.seconds)||value.pendingRate.seconds<60||value.pendingRate.seconds>600)throw new Error('Invalid rate change')
        pendingRate={at:value.pendingRate.at,seconds:value.pendingRate.seconds}
    }
    const arrivalRunway=active.find((r:string)=>r.startsWith('ESSA/'))??active[0]
    if(pending && !pendingRate && value.pending.applyRate===undefined && JSON.stringify(pending.active)===JSON.stringify(active) && pending.departureRunway===departureRunway && pending.rates[arrivalRunway]!==rates[arrivalRunway]){
        // Older clients stored a rate-only change in the runway plan slot.
        pendingRate={at:pending.at,seconds:pending.rates[arrivalRunway]}
        pending=undefined
    }
    const manualFlights=value.manualFlights || []
    if(!Array.isArray(manualFlights)||manualFlights.length>500||manualFlights.some((f:any)=>
        !f || !/^[A-Z0-9_-]{2,16}$/.test(f.callsign)||!RUNWAYS.includes(f.runway)||typeof f.aircraft!=='string'||f.aircraft.length>12||
        !['L','M','H','J','?'].includes(f.wake)||typeof f.feeder!=='string'||f.feeder.length>40||!Number.isFinite(f.eta)||f.eta<0||(f.feederEta!==undefined&&(!Number.isFinite(f.feederEta)||f.feederEta<0||f.feederEta>f.eta))||(f.departure!==undefined&&(typeof f.departure!=='string'||!/^[A-Z0-9-]{4}$/.test(f.departure)))))throw new Error('Invalid manual flight')
    const extras={automaticTrafficModes:value.automaticTrafficModes??false,trafficHighDownwindNm:value.trafficHighDownwindNm??4,timingModel:value.timingModel??'euroscope-buffer',euroscopeBufferMinutes:value.euroscopeBufferMinutes??2,euroscopeSuperstableBufferMinutes:value.euroscopeSuperstableBufferMinutes??1,euroscopeHighSpeedBufferMinutes:value.euroscopeHighSpeedBufferMinutes??6,performanceModel:value.performanceModel??'euroscope',predictionMode:value.predictionMode??'star',starDistanceMethod:value.starDistanceMethod??'vectors',starApproachSpeed:value.starApproachSpeed??250,starBaseSpeed:value.starBaseSpeed??180,starFinalNm:value.starFinalNm??10,starBaseNm:value.starBaseNm??20,starEntryAltitude:value.starEntryAltitude??18000,starDescentRate:value.starDescentRate??1800,starCruiseSpeed:value.starCruiseSpeed??450,starClimbRate:value.starClimbRate??1800,surfaceWindAuto:value.surfaceWindAuto!==false,stableBufferMinutes:value.stableBufferMinutes??5,superStableBufferMinutes:value.superStableBufferMinutes??5,
        defaultFeederMinutes:value.defaultFeederMinutes??15,maxFinalNm:value.maxFinalNm??15,vectoringMode:value.vectoringMode??1,finalLengths:value.finalLengths??DEFAULT_CONFIG.finalLengths!,delayPaths:value.delayPaths??[]}
    if(typeof extras.automaticTrafficModes!=='boolean'||!Number.isFinite(extras.trafficHighDownwindNm)||extras.trafficHighDownwindNm<0||extras.trafficHighDownwindNm>20)throw new Error('Invalid automatic traffic mode setting')
    if(!['euroscope','openap'].includes(extras.performanceModel))throw new Error('Invalid performance model')
    if(!['euroscope-buffer','performance'].includes(extras.timingModel)||!Number.isFinite(extras.euroscopeBufferMinutes)||extras.euroscopeBufferMinutes<0||extras.euroscopeBufferMinutes>15)throw new Error('EuroScope ETA buffer must be between 0 and 15 minutes')
    if(!Number.isFinite(extras.euroscopeHighSpeedBufferMinutes)||extras.euroscopeHighSpeedBufferMinutes<0||extras.euroscopeHighSpeedBufferMinutes>15)throw new Error('High-speed ETA buffer must be between 0 and 15 minutes')
    if(!Number.isFinite(extras.euroscopeSuperstableBufferMinutes)||extras.euroscopeSuperstableBufferMinutes<0||extras.euroscopeSuperstableBufferMinutes>15)throw new Error('Superstable ETA buffer must be between 0 and 15 minutes')
    if(!['star','euroscope'].includes(extras.predictionMode)||!['vectors','ese','shortest'].includes(extras.starDistanceMethod))throw new Error('Invalid STAR model')
    for(const [key,min,max] of [['starApproachSpeed',100,350],['starBaseSpeed',80,250],['starFinalNm',1,20],['starBaseNm',2,40],['starEntryAltitude',3000,25000],['starDescentRate',500,5000],['starCruiseSpeed',250,600],['starClimbRate',500,5000]] as const)if(!Number.isFinite(extras[key])||extras[key]<min||extras[key]>max)throw new Error('Invalid STAR speed profile')
    if(extras.starBaseNm<=extras.starFinalNm)throw new Error('Base profile distance must exceed final distance')
    for(const key of ['stableBufferMinutes','superStableBufferMinutes','defaultFeederMinutes','maxFinalNm','vectoringMode'] as const)
        if(!Number.isFinite(extras[key])||extras[key]<0||extras[key]>(key==='vectoringMode'?2:600))throw new Error('Invalid prediction setting')
    if(!Number.isInteger(extras.vectoringMode)||RUNWAYS.some(r=>!Number.isFinite(extras.finalLengths[r])||extras.finalLengths[r]<1||extras.finalLengths[r]>100))throw new Error('Invalid final approach setting')
    if(!Array.isArray(extras.delayPaths)||extras.delayPaths.length>100||extras.delayPaths.some((p:any)=>!p||!['ESSA','ESSB'].includes(p.airport)||
        !Array.isArray(p.runways)||!Array.isArray(p.feeders)||!Array.isArray(p.points)||p.points.length<2||p.points.length>100||
        [...p.runways,...p.feeders,...p.points].some((v:any)=>typeof v!=='string'||v.length>40)))throw new Error('Invalid delay path')
    const requestedDisplay=value.displayPreferences??{labels:{type:true,feeder:false,totalDelay:false,currentDelay:true,runway:false},panels:{winds:false,rates:false,tracks:true}}
    const displayPreferences={...requestedDisplay,labels:{...requestedDisplay.labels,type:true,currentDelay:true},panels:{...requestedDisplay.panels}}
    for(const [group,keys] of [['labels',['type','feeder','totalDelay','currentDelay','runway']],['panels',['winds','rates','tracks']]] as const)
        if(!displayPreferences[group]||Object.keys(displayPreferences[group]).some(k=>!(keys as readonly string[]).includes(k))||keys.some(k=>typeof displayPreferences[group][k]!=='boolean'))throw new Error('Invalid display preferences')
    return { ...extras,coordinations:validateCoordinations(value.coordinations), displayPreferences, active, departureRunway, rates, slots, pending, pendingRate, manualFlights, landingSpeedKnots, surfaceWindDirection, surfaceWindSpeed, stableMinutes: STABLE_MINUTES,
        superStableMinutes: SUPERSTABLE_MINUTES, frozenMinutes: value.frozenMinutes,
        unstableSeconds: value.unstableSeconds, minimumNewSeconds: value.minimumNewSeconds }
}
export function validateTelemetry(value: any, now = Date.now()): Telemetry {
    const validRunwayGeometry=(g:any):g is RunwayGeometry=>!!g&&Number.isFinite(g.latitude)&&Math.abs(g.latitude)<=90&&Number.isFinite(g.longitude)&&Math.abs(g.longitude)<=180&&Number.isFinite(g.heading)
    if(value?.simulation!==undefined&&typeof value.simulation!=='boolean')throw new Error('Invalid simulator connection flag')
    if (!value || typeof value.source !== 'string' || value.source.length > 32 || !Number.isFinite(value.timestamp) ||
        Math.abs(now - value.timestamp) > 30000 || !Array.isArray(value.flights) || value.flights.length > 1000)
        throw new Error('Missing or stale EuroScope predictions')
    if(value.terminatedCallsigns!==undefined&&(!Array.isArray(value.terminatedCallsigns)||value.terminatedCallsigns.length>1000||value.terminatedCallsigns.some((cs:any)=>typeof cs!=='string'||!/^[A-Z0-9_-]{2,16}$/.test(cs))))throw new Error('Invalid termination inventory')
    if(value.knownFlights!==undefined&&(!Array.isArray(value.knownFlights)||value.knownFlights.length>1000||value.knownFlights.some((f:any)=>!f||typeof f.callsign!=='string'||!/^[A-Z0-9_-]{2,16}$/.test(f.callsign)||['aircraft','wake','departure','arrival','runway'].some(k=>typeof f[k]!=='string'||f[k].length>16))))throw new Error('Invalid known flight plans')
    const flights=value.flights.filter((p:any)=>p?.arrival!=='ESSB').map((raw:any)=>{
        if(!raw||typeof raw!=='object')return raw
        const normalized=normalizeTopSkySpeed({...raw,dataWarnings:Array.isArray(raw.dataWarnings)?raw.dataWarnings.filter((s:any)=>typeof s==='string').slice(0,5):[]})
        const p={...normalized},warnings:string[]=[...(normalized.dataWarnings??[])]
        if(p.assignedSpeed!==undefined&&(!Number.isFinite(p.assignedSpeed)||p.assignedSpeed<0||p.assignedSpeed>600)){const label=typeof p.assignedSpeed==='number'?String(p.assignedSpeed):`${typeof p.assignedSpeed} ${String(p.assignedSpeed)}`;warnings.push(`Assigned speed ${label.slice(0,30)} unavailable; speed-based gain disabled`);p.assignedSpeed=0;p.speedDataValid=false;delete p.topskyHighSpeed}
        // SDK documentation has both 2-digit units and a 750 => M0.75
        // example. Accept either representation at the input boundary.
        if(Number.isFinite(p.assignedMach)&&p.assignedMach>=200&&p.assignedMach<=990)p.assignedMach/=10
        for(const [key,max] of [['assignedMach',99],['clearedAltitude',65000],['finalAltitude',65000]] as const){
            if(p[key]!==undefined&&(!Number.isFinite(p[key])||p[key]<0||p[key]>max)){warnings.push(`${key} unavailable`);p[key]=0;p.speedDataValid=false}
        }
        if(p.star!==undefined&&typeof p.star!=='string'){warnings.push('STAR name unavailable');delete p.star}
        if(typeof p.star==='string')p.star=p.star.slice(0,100)
        if(p.routeText!==undefined&&typeof p.routeText!=='string')delete p.routeText
        if(typeof p.routeText==='string')p.routeText=p.routeText.slice(0,4096)
        p.dataWarnings=warnings;return p
    })
    const seen = new Set()
    for (const p of flights) {
        if(p?.topskyHighSpeed!==undefined&&typeof p.topskyHighSpeed!=='boolean')throw new Error('Invalid TopSky high-speed flag')
        if(p?.topskyMissedApproach!==undefined&&typeof p.topskyMissedApproach!=='boolean')throw new Error('Invalid TopSky missed approach flag')
        if(p?.topskyHoldingPoint!==undefined&&(typeof p.topskyHoldingPoint!=='string'||! /^[A-Z0-9_-]{0,12}$/.test(p.topskyHoldingPoint)))throw new Error('Invalid TopSky holding point')
        if (!p || !/^[A-Z0-9_-]{2,16}$/.test(p.callsign) || seen.has(p.callsign) ||
            !['ESSA', 'ESSB'].includes(p.arrival) || !Number.isFinite(p.landingSeconds) ||
            !Number.isFinite(p.distanceNm) || !Number.isFinite(p.groundspeed) || !Number.isFinite(p.altitude) ||
            !Array.isArray(p.route) || p.route.length > 1000 || p.route.some((r: any) =>
                typeof r.name !== 'string' || r.name.length > 40 || !Number.isFinite(r.seconds)))
            throw new Error('Invalid EuroScope flight prediction')
        if(p.star!==undefined&&(typeof p.star!=='string'||p.star.length>100)||p.routeText!==undefined&&(typeof p.routeText!=='string'||p.routeText.length>4096)||p.assignedSpeed!==undefined&&(!Number.isFinite(p.assignedSpeed)||p.assignedSpeed<0||p.assignedSpeed>600))throw new Error('Invalid STAR or speed data')
        seen.add(p.callsign)
        for(const key of ['latitude','longitude','heading','assignedHeading','positionAgeSeconds','calculatedRouteIndex','verticalSpeed'] as const)
            if(p[key]!==undefined&&!Number.isFinite(p[key]))throw new Error('Invalid aircraft geometry')
        if(p.latitude!==undefined&&Math.abs(p.latitude)>90||p.longitude!==undefined&&Math.abs(p.longitude)>180)throw new Error('Invalid aircraft position')
        if(p.threshold!==undefined&&!validRunwayGeometry(p.threshold)){delete p.threshold;p.dataWarnings=[...(p.dataWarnings||[]),'SDK runway threshold unavailable; using published geometry']}
    }
    for(const w of Object.values(value.winds||{}) as any[])if(!w||!Number.isFinite(w.direction)||w.direction<0||w.direction>360||!Number.isFinite(w.speed)||w.speed<0||w.speed>100||!Number.isFinite(w.timestamp))throw new Error('Invalid surface wind')
    // Optional sector geometry can include inactive/extra runway pairs. It must
    // not invalidate fresh flight predictions or independently read ARR/DEP flags.
    const runways=Object.fromEntries(Object.entries(value.runways||{}).filter(([key,g])=>RUNWAYS.includes(key)&&validRunwayGeometry(g)))
    return {...value,flights,runways}
}
// A conservative acceleration allowance on the existing pre-feeder model.
// Unknown types, TMA/final traffic and missing geometry get no gain capacity.
export function gainCapacitySeconds(p:TelemetryFlight,config:EngineConfig,profile?:EngineFlight['distanceProfile']){
    const before=profile?.beforeFeederNm??0
    const performance=performanceAt(p.aircraft,p.altitude,'descent',config.performanceModel)
    if(!performance||!performance.gainEligible||p.altitude>performance.ceilingFeet)return 0
    if(p.speedDataValid===false||config.predictionMode==='euroscope'||!profile||before<=40||p.groundspeed<100||p.altitude<3000||
        (p.positionAgeSeconds??Infinity)>15||!Number.isFinite(p.latitude)||!Number.isFinite(p.longitude)||(p.verticalSpeed??0)>300)return 0
    const phaseIas=Math.min(performance.nominalIas,p.wake==='L'?180:config.starApproachSpeed??250)
    const capIas=Math.min(phaseIas,p.assignedSpeed&&p.assignedSpeed>0?p.assignedSpeed:Infinity)
    // Use a conservative adverse wind allowance where en-route wind is absent.
    const capGs=Math.min(performance.nominalTas,config.starCruiseSpeed??450,iasToTas(capIas,Math.min(p.altitude,config.starEntryAltitude??18000))-config.surfaceWindSpeed)
    const faster=Math.min(p.groundspeed+40,capGs)
    if(faster<=p.groundspeed)return 0
    const baseline=feederTrajectory(before,p,config),fast=feederTrajectory(before,p,config,faster)
    // Both candidates start from the same observed state and include the
    // response/acceleration phase; the fast candidate must also reach a
    // feasible downstream arrival without introducing extra track.
    const runway=STAR_RUNWAYS[p.runway],fix=STAR_FEEDERS[profile.id.split(':')[0]]??STAR_FEEDERS[profile.procedure.match(/^(ELTOK|NILUG|XILAN|VACRA)/)?.[1]??'']
    const heading=runway&&fix?bearingBetween(fix,runway):runway?.heading??p.heading??0
    const trajectory=(f:typeof baseline)=>arrivalTrajectory({distanceNm:profile.remainingNm,altitudeFeet:f.altitudeFeet,heading,aircraft:p.aircraft,wake:p.wake,assignedSpeed:p.assignedSpeed,initialGroundspeed:f.groundspeedKnots},config)
    const a=trajectory(baseline),b=trajectory(fast)
    if(!baseline.complete||!fast.complete||!a.feasible||!b.feasible||b.requiredExtensionNm>a.requiredExtensionNm+.1)return 0
    return Math.max(0,Math.floor(baseline.seconds+a.seconds-fast.seconds-b.seconds-15))
}
export function reconcileRunwayAssignments(input:Telemetry,edits:Record<string,FlightEdit>,previous?:EngineSnapshot|null){
    const next=reconcileMissedApproaches(input,edits,previous)
    for(const p of input.flights){
        const edit=edits[p.callsign],old=previous?.flights.find(f=>f.callsign===p.callsign)
        const assigned=edit?.runwayAssignment??old?.euroscopeRunway??(old?.runwaySource==='filed'?old.runway:undefined)
        if(!edit?.runway||assigned===undefined||assigned===p.runway)continue
        const cleared={...edit}
        delete cleared.runway;delete cleared.runwayAssignment;delete cleared.target;delete cleared.swapAt;delete cleared.arrivalProfile;delete cleared.closurePosition
        next[p.callsign]=cleared
    }
    return next
}
// Capture the flag's rising edge. Clearing it does not automatically reinsert
// the flight; an explicit Resume may reinsert it while the flag is still set.
export function reconcileMissedApproaches(input:Telemetry,edits:Record<string,FlightEdit>,previous?:EngineSnapshot|null){
    const next={...edits}
    for(const p of input.flights){
        if(p.arrival!=='ESSA'||!p.topskyMissedApproach||(p.positionAgeSeconds??0)>15)continue
        const old=previous?.flights.find(f=>f.callsign===p.callsign),e=next[p.callsign]||{}
        if(old?.topskyMissedApproach&&!old.lost||e.mode==='removed')continue
        next[p.callsign]={...e,mode:'missed',changedAt:input.timestamp,order:undefined,target:undefined,swapAt:undefined,requeueAt:undefined,landedAt:undefined,closurePosition:undefined}
    }
    return next
}
export function validateEdits(value: any): Record<string, FlightEdit> {
    if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length > 1000) throw new Error('Invalid flight edits')
    const result: Record<string, FlightEdit> = {}
    for (const [callsign, raw] of Object.entries(value)) {
        const e = raw as FlightEdit
        if (!/^[A-Z0-9_-]{2,16}$/.test(callsign) || !e || typeof e !== 'object' ||
            (e.runway !== undefined && !RUNWAYS.includes(e.runway)) ||
            (e.runwayAssignment!==undefined&&(typeof e.runwayAssignment!=='string'||e.runwayAssignment!==''&&!RUNWAYS.includes(`ESSA/${e.runwayAssignment}`))) ||
            (e.mode !== undefined && !['sequenced', 'desequenced', 'removed', 'missed'].includes(e.mode))) throw new Error('Invalid flight edit')
        for (const key of ['slotBefore', 'slotAfter', 'order', 'recomputeAt', 'changedAt', 'target','swapAt','requeueAt','landedAt','refreshDelayAt','releaseDelayAt','etaFfOverride','sequenceAt'] as const)
            if (e[key] !== undefined && (!Number.isFinite(e[key]) || e[key]! < 0)) throw new Error('Invalid flight edit')
        if ((e.slotBefore || 0) > 999 || (e.slotAfter || 0) > 999) throw new Error('Flight slot too large')
        if(e.maximumDelayMinutes!==undefined&&![0,3,5,10,15].includes(e.maximumDelayMinutes))throw new Error('Select a maximum delay of 0, 3, 5, 10 or 15 minutes')
        if(e.closurePosition&&(!e.closurePosition.id||typeof e.closurePosition.id!=='string'||!['before','after'].includes(e.closurePosition.side)))throw new Error('Invalid closure position')
        if(e.arrivalProfile!==undefined&&(typeof e.arrivalProfile!=='string'||e.arrivalProfile.length>100))throw new Error('Invalid arrival profile')
        if(e.orderExplicit!==undefined&&typeof e.orderExplicit!=='boolean')throw Error('Invalid order intent')
        if(e.sequenceEditVersion!==undefined&&e.sequenceEditVersion!==2)throw Error('Invalid sequence edit version')
        if(e.targetKind!==undefined&&!['time','sequence'].includes(e.targetKind))throw new Error('Invalid target purpose')
        if(e.recoveryEntry&&(!RECOVERY_IAFS.includes(e.recoveryEntry.fix)||!RUNWAYS.includes(`ESSA/${e.recoveryEntry.runway}`)||!Number.isFinite(e.recoveryEntry.at)||e.recoveryEntry.at<0))throw new Error('Invalid recovery entry')
        if(e.orderGroup!==undefined&&(typeof e.orderGroup!=='string'||!/^[a-z0-9-]{1,64}$/.test(e.orderGroup)))throw new Error('Invalid sequence edit group')
        result[callsign] = { ...e }
    }
    return result
}
export function effectiveConfig(config: EngineConfig, time: number): EngineConfig {
    const current={...config,active:[...config.active],rates:{...config.rates}}
    const events=[...(config.pending?[{kind:'configuration',at:config.pending.at}]:[]),...(config.pendingRate?[{kind:'rate',at:config.pendingRate.at}]:[])].sort((a,b)=>a.at-b.at||(a.kind==='configuration'?-1:1))
    for(const event of events){
        if(event.at>time)continue
        if(event.kind==='configuration'){
            current.active=[...config.pending!.active]
            current.departureRunway=config.pending!.departureRunway??current.departureRunway
            // A runway configuration owns its selected arrival rate, not a
            // stale snapshot of all other runways' rates.
            if(config.pending!.applyRate!==false)for(const runway of current.active)current.rates[runway]=config.pending!.rates[runway]
        }else{
            const runway=current.active.find(r=>r.startsWith('ESSA/'))??current.active[0]
            current.rates[runway]=config.pendingRate!.seconds
        }
    }
    const essa=current.active.filter(r=>r.startsWith('ESSA/'))
    return {...current,active:current.active.filter(r=>!r.startsWith('ESSA/')||r===essa[0]),departureRunway:current.departureRunway??essa[1]??DEFAULT_CONFIG.departureRunway}
}
export function rateDistanceNm(seconds: number, runway: string, config: EngineConfig) {
    const heading = ({'01L':10,'01R':10.4,'08':75.9,'19L':190.4,'19R':190,'26':255.9,'12':120,'30':300} as Record<string,number>)[runway.split('/')[1]] || 0
    const headwind = config.surfaceWindDirection===0?0:config.surfaceWindSpeed * Math.cos((config.surfaceWindDirection-heading)*Math.PI/180)
    return seconds / 3600 * Math.max(50,config.landingSpeedKnots-headwind)
}
export function validateLockedEdits(snapshot:EngineSnapshot|null,previous:Record<string,FlightEdit>,next:Record<string,FlightEdit>,config?:EngineConfig){
    // Phase locks constrain automatic scheduling, not an operator's explicit action.
    // Transport boundaries validate edits and operator permissions separately.
}
function chooseState(old: EngineFlight | undefined, ffSeconds: number, landingSeconds: number, age: number, config: EngineConfig) {
    if (old && old.state>=1 && old.state<=3) {
        if(landingSeconds<=config.frozenMinutes*60)return 3
        if(ffSeconds<=config.superStableMinutes*60)return Math.max(2,old.state)
        return old.state
    }
    if (age < config.unstableSeconds) return 0
    if (landingSeconds <= config.frozenMinutes * 60) return 3
    if (ffSeconds <= config.superStableMinutes * 60 || ((old?.state || 0)>=2 && ffSeconds <= (config.superStableMinutes + (config.superStableBufferMinutes??5)) * 60)) return 2
    if (ffSeconds <= config.stableMinutes * 60 || ((old?.state || 0) >= 1 && ffSeconds <= (config.stableMinutes + (config.stableBufferMinutes??5)) * 60)) return 1
    return 0
}
function afterSlots(time: number, runway: string, config: EngineConfig): number {
    for (const s of [...config.slots].filter(s => s.runway === runway).sort((a, b) => a.begin - b.begin))
        if (time >= s.begin && time < s.end) time = s.end
    return time
}
// Reserve actual feeder crossing times, independently of runway order. A
// different approach length may legitimately give a later landing an earlier
// feeder crossing. Only overlapping entry slots need to move.
function entrySlot(time:number,transfer:number,f:EngineFlight,reservations:EngineFlight[],config:EngineConfig,interval:number){
    let feederDelay=0,closureDelay=0
    const slots=reservations.filter(p=>p.callsign!==f.callsign).sort((a,b)=>a.staFf-b.staFf)
    for(let pass=0;pass<=slots.length+config.slots.length+2;pass++){
        const open=afterSlots(time,`${f.arrival}/${f.runway}`,config);closureDelay+=open-time;time=open
        let moved=false
        for(const other of slots){
            const otherRate=effectiveConfig(config,other.sta).rates[`${other.arrival}/${other.runway}`]??interval/1000
            const gap=Math.max(interval,ms(otherRate)),entry=time-transfer
            const before=gap+ms((f.slotAfter+other.slotBefore)*60),after=gap+ms((other.slotAfter+f.slotBefore)*60)
            if(entry+before<=other.staFf+1)break
            if(entry>=other.staFf+after-1)continue
            const next=other.staFf+after+transfer;feederDelay+=next-time;time=next;moved=true;break
        }
        if(!moved)return {time,feederDelay,closureDelay}
    }
    throw Error('Unable to allocate feeder crossing')
}
export function wakeDistanceNm(leader:string,follower:string) {
    return leader === 'J' ? ({ H: 6, M: 7, L: 8 }[follower] || 3) : leader === 'H' ? ({ H: 4, M: 5, L: 6 }[follower] || 3) : leader === 'M' && follower === 'L' ? 5 : 3
}
export function wakeInterval(leader: string, follower: string, runway: string, config: EngineConfig) {
    // ICAO distance planning matrix; not RECAT. Source: EUROCONTROL RECAT-EU ed.2, table 1.
    const nm = wakeDistanceNm(leader,follower)
    const heading = ({ '01L': 10, '01R': 10.4, '08': 75.9, '19L': 190.4, '19R': 190, '26': 255.9, '12': 120, '30': 300 } as Record<string, number>)[runway.split('/')[1]] || 0
    const headwind = config.surfaceWindDirection===0?0:config.surfaceWindSpeed * Math.cos((config.surfaceWindDirection - heading) * Math.PI / 180)
    return nm / Math.max(50, config.landingSpeedKnots - headwind) * 3600
}
export function windConfig(config:EngineConfig,airport:string,winds:Telemetry['winds'],now:number):EngineConfig {
    const wind=winds?.[airport]
    return config.surfaceWindAuto!==false && wind && now-wind.timestamp<3600000 && now>=wind.timestamp-30000 ?
        {...config,surfaceWindDirection:wind.direction,surfaceWindSpeed:wind.speed}:config
}
export function routeRunwayGeometry(p:TelemetryFlight):RunwayGeometry|undefined {
    if(p.arrival!=='ESSA')return undefined
    const threshold=p.route.find(r=>r.name===`SA${p.runway}`),final=p.route.find(r=>r.name===`FI${p.runway}`)
    if(!threshold||!final||![threshold.latitude,threshold.longitude,final.latitude,final.longitude].every(Number.isFinite))return undefined
    const a={latitude:final.latitude!,longitude:final.longitude!},b={latitude:threshold.latitude!,longitude:threshold.longitude!},heading=bearingBetween(a,b)
    const relative=finalPosition(a,{...b,heading}),distance=Math.hypot(relative.along,relative.cross)
    const nominal=Number(p.runway.slice(0,2))*10%360
    if(distance<1||distance>25||headingDifference(heading,nominal)>20)return undefined
    return {...b,heading}
}
export function euroscopeFeederBufferMinutes(p:TelemetryFlight,config:EngineConfig,old?:EngineFlight){
    const feeder=p.route.find(point=>FEEDERS.some(g=>g.airport===p.arrival&&(g.fixes as readonly string[]).includes(point.name)))
    const near=!!old&&old.state>=2&&old.state<=3||!!feeder&&feeder.seconds+Math.min(config.euroscopeBufferMinutes??2,config.euroscopeSuperstableBufferMinutes??1)*60<=SUPERSTABLE_MINUTES*60||p.landingSeconds>0&&p.landingSeconds<=config.frozenMinutes*60
    const normal=config.euroscopeBufferMinutes??2
    return near?Math.min(normal,config.euroscopeSuperstableBufferMinutes??1):normal
}
export function euroscopeBufferMinutes(p:TelemetryFlight,config:EngineConfig,old?:EngineFlight){
    const base=euroscopeFeederBufferMinutes(p,config,old)
    return predictLanding(p,config,base,old?.landingPrediction,old?.lastSeen??0).correctionSeconds/60
}
export function correctedPrediction(p:TelemetryFlight,config:EngineConfig,old?:EngineFlight,timestamp=Date.now()) {
    if(config.timingModel==='euroscope-buffer')return {seconds:predictLanding(p,config,euroscopeFeederBufferMinutes(p,config,old),old?.landingPrediction,timestamp).seconds,source:'route' as const,trajectory:undefined,vectorDetection:undefined,vectorCandidateSince:undefined,distanceProfile:undefined,feederSeconds:undefined,feeder:undefined,passedFeeder:undefined,error:undefined}
    const distance=config.predictionMode!=='euroscope'?starPrediction(p,config,old):undefined
    let trajectory=distance?.trajectory
    let seconds=distance?.seconds??p.landingSeconds, source:EngineFlight['predictionSource']=distance?(distance.error?'unavailable':'star-distance'):'route'
    const group=FEEDERS.find(g=>g.airport===p.arrival && p.route.some(r=>g.fixes.some(f=>f===r.name)))
    for(const path of distance?[]:config.delayPaths||[]) {
        if(path.airport!==p.arrival||!path.runways.some(r=>r==='*'||r===p.runway)||!path.feeders.some(f=>f==='*'||f===group?.name))continue
        const start=p.route.findIndex((r,i)=>r.name===path.points[0]&&path.points.every((name,j)=>p.route[i+j]?.name===name))
        if(start<0)continue
        const end=start+path.points.length-1
        const calculated=p.calculatedRouteIndex??-1
        const next=calculated>=start?calculated+1:start
        if(next>=end)continue
        const a=p.route[next],b=p.route[end]
        // A shortcut replaces the remaining arc between its endpoints. Their
        // coordinates are required: removing all elapsed time would teleport.
        if([a.latitude,a.longitude,b.latitude,b.longitude].every(v=>Number.isFinite(v))) {
            const pos=finalPosition({latitude:a.latitude!,longitude:a.longitude!},{latitude:b.latitude!,longitude:b.longitude!,heading:0})
            const direct=Math.hypot(pos.along,pos.cross)/Math.max(100,p.groundspeed)*3600
            seconds-=Math.max(0,b.seconds-a.seconds-direct);source='delaypath'
        }
    }
    const passed=distance?.passedFeeder??(old?.passedFeeder||!!group&&!p.route.some(r=>group.fixes.some(f=>f===r.name)&&r.seconds>=0))
    const mode=config.vectoringMode??1,threshold=p.threshold??routeRunwayGeometry(p)??(distance?STAR_RUNWAYS[p.runway]:undefined)
    const eligible=(old?.state||0)>=2 || (distance?.feederSeconds!==undefined?distance.feederSeconds<=config.superStableMinutes*60:p.route.some(r=>group?.fixes.some(f=>f===r.name)&&r.seconds<=config.superStableMinutes*60))
    let vectorDetection:EngineFlight['vectorDetection'],vectorCandidateSince:number|undefined
    const fresh=(p.positionAgeSeconds??0)<=15
    if(mode>0&&eligible&&(mode===2||passed)&&fresh&&threshold&&Number.isFinite(p.latitude)&&Number.isFinite(p.longitude)&&Number.isFinite(p.heading)&&p.groundspeed>=60){
        const point=p as GeoPoint,final=finalPosition(point,threshold)
        const onFinal=final.along>=0&&final.along<=(config.maxFinalNm??15)&&Math.abs(final.cross)<=.35&&headingDifference(p.heading!,threshold.heading)<=15
        const explicit=(p.assignedHeading??0)>0&&(p.assignedHeading??0)<=360
        const index=p.calculatedRouteIndex??-1,a=p.route[index],b=p.route[index+1]
        let offRoute=false
        if(a&&b&&[a.latitude,a.longitude,b.latitude,b.longitude].every(Number.isFinite)){
            const heading=bearingBetween(a as GeoPoint,b as GeoPoint),relative=finalPosition(point,{latitude:b.latitude!,longitude:b.longitude!,heading})
            offRoute=Math.abs(relative.cross)>2.5||(Math.abs(relative.cross)>1&&headingDifference(p.heading!,heading)>40)
        }
        const direct=p.direct&&p.route.find(r=>r.name===p.direct&&Number.isFinite(r.latitude)&&Number.isFinite(r.longitude))
        if(direct&&headingDifference(p.heading!,bearingBetween(point,direct as GeoPoint))<=25)offRoute=false
        vectorCandidateSince=offRoute?old?.vectorCandidateSince??timestamp:undefined
        if(onFinal)vectorDetection='final'
        else if(explicit)vectorDetection='heading'
        else if(offRoute&&timestamp-vectorCandidateSince!>=6000)vectorDetection='off-route'
        if(vectorDetection){
            const headwind=config.surfaceWindDirection===0?0:config.surfaceWindSpeed*Math.cos((config.surfaceWindDirection-threshold.heading)*Math.PI/180)
            seconds=vectoringSeconds(point,p.heading!,threshold,config.finalLengths?.[`${p.arrival}/${p.runway}`]??10,p.groundspeed,vectorDetection==='final'?p.groundspeed:config.landingSpeedKnots-headwind)
            if(distance){
                const path=vectoringDistance(point,p.heading!,threshold,config.finalLengths?.[`${p.arrival}/${p.runway}`]??10,p.groundspeed)
                trajectory=arrivalTrajectory({distanceNm:path.turnNm+path.finalNm,altitudeFeet:p.altitude,heading:threshold.heading,aircraft:p.aircraft,wake:p.wake,assignedSpeed:p.assignedSpeed,initialGroundspeed:p.groundspeed,observedFinal:vectorDetection==='final'},config)
                seconds=trajectory.seconds;source=vectorDetection==='final'?'final-position':'vector-profile'

                if(distance.distanceProfile)distance.distanceProfile.remainingNm=path.turnNm+path.finalNm
            }else source='vectoring'
        }
    }
    return {seconds:Math.max(0,seconds),trajectory,source,vectorDetection,vectorCandidateSince,distanceProfile:distance?.distanceProfile,feederSeconds:distance?.feederSeconds,feeder:distance?.feeder,passedFeeder:distance?.passedFeeder,error:source==='unavailable'?distance?.error:undefined}

}
const explicitOrder=(e:FlightEdit|undefined)=>e?.order!==undefined&&e.orderExplicit!==false
const feederScheduled=(f:EngineFlight)=>!f.passedFeeder&&f.feederEtaAvailable!==false&&FEEDERS.some(g=>g.airport===f.arrival&&(g.fixes as readonly string[]).includes(f.ff))
function currentStableSlot(f:EngineFlight,last:EngineFlight|undefined,config:EngineConfig,winds:Telemetry['winds'],now:number,reservations:EngineFlight[],timing?:{anchor:number;transfer:number}){
    const runway=`${f.arrival}/${f.runway}`,live=timing?.anchor??f.liveBufferedEta!,transfer=timing?.transfer??live-f.etaFf
    const first=Math.max(live,f.minimumArrival,f.runwayAvailableFrom??-Infinity)
    // Search constant-rate windows: an earlier slot cannot borrow the faster
    // rate applicable at its old time after a planned change.
    const boundaries=[...new Set([config.pending?.at,config.pendingRate?.at].filter((at):at is number=>at!==undefined&&at>first))].sort((a,b)=>a-b)
    const windows=[first,...boundaries]
    for(let i=0;i<windows.length;i++){
        const windowStart=windows[i],end=windows[i+1]??Infinity
        const plan=windConfig(effectiveConfig(config,windowStart),f.arrival,winds,now)
        if(!plan.active.includes(runway)&&!f.secondaryRunwayAccepted)continue
        const rate=plan.rates[runway]
        const gap=ms(Math.max(rate,last?wakeInterval(last.wake,f.wake,runway,plan):0))+ms(((last?.slotAfter??0)+f.slotBefore)*60)
        const start=Math.max(windowStart,last?last.sta+gap:-Infinity)
        const time=feederScheduled(f)?entrySlot(start,transfer,f,reservations,config,ms(rate)).time:afterSlots(start,runway,config)
        if(time<end)return {time,windowStart,plan,rate,gap}
    }
}
export function migrateSequenceEdits(edits:Record<string,FlightEdit>,snapshot?:EngineSnapshot):Record<string,FlightEdit>{
    const old=new Map(snapshot?.flights.map(f=>[f.callsign,f])??[])
    const groups=new Map<string,FlightEdit[]>()
    for(const e of Object.values(edits))if(e.orderGroup){const members=groups.get(e.orderGroup)??[];members.push(e);groups.set(e.orderGroup,members)}
    return Object.fromEntries(Object.entries(edits).map(([name,raw])=>{
        const members=raw.orderGroup?groups.get(raw.orderGroup)!:[]
        let e=raw
        if(raw.orderExplicit===undefined&&members.length>2&&members.some(p=>p.target!==undefined&&!p.swapAt))
            e={...e,orderExplicit:raw.target!==undefined&&!raw.swapAt}

        const f=old.get(name)
        if(f?.recoveryStartedAt&&(e.changedAt??0)<=f.recoveryStartedAt&&(e.requeueAt??0)<=f.recoveryStartedAt)
            return [name,{...e,target:undefined,order:undefined,closurePosition:undefined,swapAt:undefined,targetKind:'sequence' as const}]
        if(e.swapAt&&e.target!==undefined&&e.sequenceEditVersion!==2)return [name,{...e,target:undefined,targetKind:'sequence' as const,orderExplicit:true,
            recomputeAt:f?.retiredSwapAt===e.swapAt?e.recomputeAt:Math.max(e.recomputeAt??0,e.swapAt,(f?.recomputedAt??0)+1)}]
        const legacySlot=e.targetKind===undefined&&e.target!==undefined&&e.order!==undefined&&!!f?.trajectory&&f.state>=2&&f.state<=3&&f.tmaTiming?.instructionSource!=='manual'&&!e.closurePosition&&!e.requeueAt
        return [name,e.targetKind==='sequence'||legacySlot?{...e,target:undefined,targetKind:'sequence' as const}:e]
    }))
}
export function reorderEdits(snapshot:EngineSnapshot,edits:Record<string,FlightEdit>,callsign:string,displayTime:number,view='Runway',config?:EngineConfig,closurePosition?:FlightEdit['closurePosition']) {
    const flight=snapshot.flights.find(f=>f.callsign===callsign)
    if(!flight||flight.lost||flight.issue||flight.mode!=='sequenced')throw new Error('Only available aircraft can be reordered')
    const runway=edits[callsign]?.runway||`${flight.arrival}/${flight.runway}`
    const original=snapshot.flights.filter(f=>!f.lost&&!f.issue&&f.mode==='sequenced'&&f.state!==4&&
        (edits[f.callsign]?.runway||`${f.arrival}/${f.runway}`)===runway).sort((a,b)=>a.order-b.order)
    const queue=original.filter(f=>f.callsign!==callsign)
    // The original confirms a move before the first strictly later slot.
    // Equality must cross the neighbouring slot instead of undoing the drag.
    const position=queue.findIndex(f=>(view==='ACC'?f.staFf:f.sta)>displayTime)
    queue.splice(position<0?queue.length:position,0,flight)
    const changes:Record<string,FlightEdit>=JSON.parse(JSON.stringify(migrateSequenceEdits(edits,snapshot)))
    const orderGroup=`${snapshot.timestamp}-${Math.random().toString(36).slice(2,10)}`
    // The pointer chooses sequence position. An order change does not issue
    // an absolute landing time to every aircraft whose position changes.
    queue.forEach((f,i)=>{
        if(f.callsign===original[i]?.callsign)return
        const slot=original[i]
        const explicitTime=changes[f.callsign]?.target!==undefined&&(changes[f.callsign]?.targetKind==='time'||f.state===1&&changes[f.callsign]?.targetKind!=='sequence'||f.tmaTiming?.instructionSource==='manual')
        const reinsert=f.callsign===callsign&&flight.state===4
        changes[f.callsign]={...changes[f.callsign],order:slot?.order??(original.at(-1)?.order??-1)+1,orderExplicit:f.callsign===callsign?true:changes[f.callsign]?.orderExplicit??false,sequenceEditVersion:2,
            target:reinsert?slot?.sta??Math.max(snapshot.timestamp,displayTime):explicitTime?changes[f.callsign].target:undefined,targetKind:explicitTime||reinsert?'time':'sequence',orderGroup,swapAt:undefined,changedAt:snapshot.timestamp,
            ...(f.callsign===callsign&&flight.state===4?{requeueAt:snapshot.timestamp,recomputeAt:snapshot.timestamp,landedAt:undefined}: {})}
    })
    // Preserve ordinary slot insertion; only a deliberate closure-side drop
    // changes which side of the blocked interval this flight occupies.
    changes[callsign]={...changes[callsign],closurePosition}
    if(closurePosition&&config?.slots.some(s=>s.id===closurePosition.id&&s.runway===runway)){
        changes[callsign]={...changes[callsign],order:queue.findIndex(f=>f.callsign===callsign),changedAt:snapshot.timestamp}
    }
    validateLockedEdits(snapshot,edits,changes,config)
    return changes
}
// One-way dependency: raw route ETA -> runway schedule -> feeder schedule -> delay.
function sequenceCandidates(flights:EngineFlight[]){
    const lanes=new Map<string,EngineFlight[]>()
    for(const flight of flights){
        // A flight which already crossed a feeder must not be overtaken by
        // its upstream follower just because its approach is predicted longer.
        const key=flight.distanceProfile?`feeder:${flight.ff}`:`flight:${flight.callsign}`
        const lane=lanes.get(key)||[];lane.push(flight);lanes.set(key,lane)
    }
    for(const lane of lanes.values())lane.sort((a,b)=>a.etaFf-b.etaFf||a.eta-b.eta||a.callsign.localeCompare(b.callsign))
    const result:EngineFlight[]=[]
    while(lanes.size){
        const head=[...lanes.entries()].sort((a,b)=>a[1][0].eta-b[1][0].eta||a[1][0].callsign.localeCompare(b[1][0].callsign))[0]
        result.push(head[1].shift()!);if(!head[1].length)lanes.delete(head[0])
    }
    return result
}
function preserveEnteredOrder(queue:EngineFlight[],old:Map<string,EngineFlight>,edits:Record<string,FlightEdit>,fresh:(name:string)=>boolean){
    const edges=new Map(queue.map(f=>[f.callsign,new Set<string>()])),degree=new Map(queue.map(f=>[f.callsign,0]))
    for(let i=0;i<queue.length;i++)for(let j=i+1;j<queue.length;j++){
        const a=queue[i],b=queue[j],pa=old.get(a.callsign),pb=old.get(b.callsign),ea=edits[a.callsign]??{},eb=edits[b.callsign]??{}
        // Ranks written by the same controller edit retain their relative
        // meaning after preceding aircraft land and queue indices shrink.
        const sameGroup=ea.orderGroup&&eb.orderGroup?ea.orderGroup===eb.orderGroup:!ea.orderGroup&&!eb.orderGroup&&ea.changedAt!==undefined&&ea.changedAt===eb.changedAt
        const sharedEdit=explicitOrder(ea)&&explicitOrder(eb)&&sameGroup&&ea.order!==eb.order
        const selectedRecompute=(f:EngineFlight,p:EngineFlight|undefined,e:FlightEdit)=>!!f.euroscopeBaseline&&f.state<3&&!!p&&(e.recomputeAt??0)>p.recomputedAt
        let before:string|undefined,after:string|undefined
        if(sharedEdit){[before,after]=ea.order!<eb.order!?[a.callsign,b.callsign]:[b.callsign,a.callsign]}
        else if(pa&&pb&&pa.landingEtaAvailable!==false&&pb.landingEtaAvailable!==false&&pa.editTracking&&pb.editTracking&&pa.mode==='sequenced'&&pb.mode==='sequenced'&&pa.runway===a.runway&&pb.runway===b.runway&&
            (pa.state>=2||a.state>=2)&&(pb.state>=2||b.state>=2)&&
            !(selectedRecompute(a,pa,ea)&&selectedRecompute(b,pb,eb))&&
            !(selectedRecompute(a,pa,ea)&&pa.state<2)&&!(selectedRecompute(b,pb,eb)&&pb.state<2)&&
            !(fresh(a.callsign)&&ea.order!==undefined&&ea.order!==pa.order)&&!(fresh(b.callsign)&&eb.order!==undefined&&eb.order!==pb.order)){
            [before,after]=pa.order<pb.order?[a.callsign,b.callsign]:[b.callsign,a.callsign]
        }
        if(before&&after&&!edges.get(before)!.has(after)){edges.get(before)!.add(after);degree.set(after,degree.get(after)!+1)}
    }
    const remaining=[...queue],result:EngineFlight[]=[]
    while(remaining.length){
        const index=remaining.findIndex(f=>degree.get(f.callsign)===0)
        // Contradictory legacy ranks cannot justify automatic reshuffling.
        if(index<0)return [...queue].sort((a,b)=>(old.get(a.callsign)?.order??a.order)-(old.get(b.callsign)?.order??b.order))
        const f=remaining.splice(index,1)[0];result.push(f)
        for(const next of edges.get(f.callsign)!)degree.set(next,degree.get(next)!-1)
    }
    return result
}
function surfacePosition(p:TelemetryFlight,runways:Record<string,RunwayGeometry>,maxAlong=-.1){
    if(!Number.isFinite(p.latitude)||!Number.isFinite(p.longitude)||!Number.isFinite(p.heading))return undefined
    const geometry={...runways,...(p.threshold?{[`${p.arrival}/${(p as EngineFlight).euroscopeRunway??p.runway}`]:p.threshold}:{})}
    return Object.entries(geometry).filter(([key])=>key.startsWith('ESSA/')).map(([runway,threshold])=>({runway,...finalPosition(p as GeoPoint,threshold),heading:threshold.heading}))
        .filter(pos=>pos.along<=maxAlong&&pos.along>=-2&&Math.abs(pos.cross)<.12&&headingDifference(p.heading!,pos.heading)<20)
        .sort((a,b)=>Math.abs(a.cross)-Math.abs(b.cross))[0]
}
export function dragChangesTime(state:number,previousPosition:number,nextPosition:number,forceTime=false){
    return state===1&&(forceTime||previousPosition===nextPosition)
}
export function retimeEdits(snapshot:EngineSnapshot,edits:Record<string,FlightEdit>,callsign:string,displayTime:number,view='Runway',config?:EngineConfig){
    const flight=snapshot.flights.find(f=>f.callsign===callsign)
    if(!flight||flight.state!==1)throw new Error('Only Stable aircraft can receive a manual time by dragging')
    const target=view==='ACC'?flight.sta+(displayTime-flight.staFf):displayTime
    if(!Number.isFinite(target)||target<=snapshot.timestamp)throw new Error('Choose a future time')
    const changes=reorderEdits(snapshot,edits,callsign,displayTime,view,config)
    // Changing a Stable time does not exchange the other flights' time slots.
    changes[callsign]={...changes[callsign],order:changes[callsign]?.order??flight.order,target,targetKind:'time',changedAt:snapshot.timestamp,closurePosition:undefined,swapAt:undefined}
    validateLockedEdits(snapshot,edits,changes,config)
    return changes
}
// Scheduled times and old delays are NEVER fed back into the input ETA.
export function runEngine(input: Telemetry, config: EngineConfig, edits: Record<string, FlightEdit>, previous?: EngineSnapshot): EngineSnapshot {
    if (previous && input.timestamp <= previous.timestamp) return previous
    const lifecycle=liveFlightLifecycle(input,edits,previous)
    edits=lifecycle.edits;previous=lifecycle.previous
    input=retainHandoverClearances(input,previous)
    input={...input,flights:input.flights.map(normalizeTopSkySpeed)}
    const now = input.timestamp
    const automaticCorrections:AutomaticCorrection[]=[...(previous?.automaticCorrections??[])].slice(-50)
    const previousEtas=new Map(previous?.flights.map(f=>[f.callsign,f.eta])||[])
    // Public ETA is a live forecast. Schedule against the accepted capture,
    // including when loading an older checkpoint, without mutating that checkpoint.
    if(config.timingModel==='euroscope-buffer'&&input.source!=='DEMO'&&previous)
        previous={...previous,flights:previous.flights.map(f=>f.euroscopeBaseline?{...f,eta:f.euroscopeBaseline.eta}:f)}
    const originalEdits=edits
    edits=migrateSequenceEdits(edits,previous)
    const retiredTargets=new Set(Object.keys(originalEdits).filter(name=>originalEdits[name].target!==undefined&&edits[name]?.target===undefined))
    const currentConfig = effectiveConfig(config, now)
    const slotsKey = JSON.stringify(config.slots)
    const closuresChanged = !!previous && previous.slotsKey !== slotsKey
    const oldByCallsign = new Map(previous?.flights.map(f => [f.callsign, f]) || [])
    const transientFlights:Record<string,EngineFlight>={}
    if(previous?.source===input.source&&previous.simulation===input.simulation){
        for(const f of [...Object.values(previous.transientFlights??{}),...previous.flights])
            if(f.state!==4&&now-f.lastSeen<=120000&&!input.terminatedCallsigns?.includes(f.callsign)&&edits[f.callsign]?.mode!=='removed')transientFlights[f.callsign]=f
    }
    const reacquired=new Set<string>()
    for(const p of input.flights){
        const f=transientFlights[p.callsign]
        if(!oldByCallsign.has(p.callsign)&&f&&f.departure===p.departure&&f.arrival===p.arrival&&f.aircraft===p.aircraft){oldByCallsign.set(p.callsign,f);reacquired.add(p.callsign)}
        delete transientFlights[p.callsign]
    }
    // Keep only feeder identity/cutoff evidence across a short disconnect, not
    // old allocations or ETA values that could reseed a reconnected flight.
    const feederPassages=retainedFeederPassages(input,previous)
    const freshEdit=(callsign:string)=>{
        const old=oldByCallsign.get(callsign),e=edits[callsign]||{}
        return old?.editTracking ? old.appliedOrder!==e.order||old.appliedTarget!==e.target||old.appliedChangedAt!==e.changedAt||old.appliedOrderGroup!==e.orderGroup :
            (e.changedAt??0)>=(previous?.timestamp??Infinity)
    }
    const freshOrder=(name:string)=>{
        const e=edits[name],old=oldByCallsign.get(name)
        return e?.order!==undefined&&freshEdit(name)&&(!old||e.order!==(old.editTracking?old.appliedOrder:old.order)||e.orderGroup!==old.appliedOrderGroup)
    }
    const winds=input.winds??previous?.winds
    const landingGeometry={...Object.fromEntries(Object.entries(STAR_RUNWAYS).map(([key,value])=>[`ESSA/${key}`,value])),...input.runways}
    const traffic=input.flights.filter(f=>f.arrival==='ESSA')
    const present = new Set(traffic.map(f => f.callsign))
    const grounded:Record<string,number>={}
    const reservations=manualReservationLifecycle(input,config,edits,previous)
    edits=pruneExpiredManualEdits(edits,{retiredManualFlights:reservations.retired})
    const manual=reservations.active.filter(f=>f.runway.startsWith('ESSA/')&&!present.has(f.callsign))
    const manualCalls=new Set(manual.map(f=>f.callsign))
    const predictions:TelemetryFlight[]=[...traffic,...manual.map(f=>({callsign:f.callsign,aircraft:f.aircraft,wake:f.wake,departure:f.departure??'----',arrival:f.runway.split('/')[0],runway:f.runway.split('/')[1],
        route:f.feeder==='OTHER'?[]:[{name:f.feeder,seconds:f.feederEta!==undefined?(f.feederEta-now)/1000:(f.eta-now)/1000-(config.defaultFeederMinutes??15)*60}],landingSeconds:(f.eta-now)/1000,distanceNm:100,groundspeed:140,altitude:10000}))]
    manual.forEach(f=>present.add(f.callsign))
    // Demand uses an unmodified forecast, not the mode's expected path or STA.
    // Reuse the preceding trusted neutral observation; bootstrap new tracks once.
    const automaticTraffic=config.automaticTrafficModes===true&&config.timingModel==='euroscope-buffer'&&input.source!=='DEMO'
    const neutralCache=new Map<string,{runway:string;prediction:LandingPrediction}>()
    const demand:TrafficDemandFlight[]=automaticTraffic?traffic.map(p=>{
        const old=oldByCallsign.get(p.callsign),e=edits[p.callsign]??{}
        const runway=e.runway??(p.runway?`${p.arrival}/${p.runway}`:currentConfig.active[0])
        const sameIdentity=old?.runway===runway.split('/')[1]&&old.arrival===p.arrival&&old.departure===p.departure
        const currentDestination=Number.isFinite(p.landingSeconds)&&p.landingSeconds>=0&&p.landingSeconds<=14400&&p.route.length>0
        const trusted=sameIdentity?old.trafficNeutralGuard?.trusted:undefined
        const neutralProfile=sameIdentity?old.trafficNeutralPrediction:undefined
        const retainedEta=trusted?.eta??(neutralProfile&&['aircraft-profile','vector-position','final-position','arrival-profile','recovery-iaf'].includes(neutralProfile.method)?old?.trafficNeutralEta:undefined)
        const retainedTiming=sameIdentity&&now-old.lastSeen>=0&&now-old.lastSeen<=15000&&!old.issue&&old.landingEtaAvailable!==false&&Number.isFinite(retainedEta)
        let eta=sameIdentity&&!old.issue?old.trafficNeutralEta:undefined,independentDestination=false
        if(!currentDestination&&retainedTiming)eta=retainedEta
        if(eta===undefined||!currentDestination&&!retainedTiming){
            const cfg=windConfig(currentConfig,p.arrival,winds,now),threshold=input.runways?.[runway]??p.threshold??STAR_RUNWAYS[runway.split('/')[1]]
            let prediction=predictLanding({...p,runway:runway.split('/')[1],threshold},cfg,euroscopeFeederBufferMinutes(p,config,old),old?.trafficNeutralPrediction??old?.landingPrediction,now)
            // A selected arrival profile is independently usable without an SDK
            // destination estimate. A generic zero-time fallback is not demand.
            const selected=!currentDestination&&e.arrivalProfile?manualArrivalProfile({...p,runway:runway.split('/')[1],threshold},cfg,e.arrivalProfile,old,now,!!old?.missedRecovery||p.topskyMissedApproach===true):undefined
            if(selected?.landing){prediction=selected.landing;independentDestination=true}
            neutralCache.set(p.callsign,{runway,prediction});eta=now+prediction.seconds*1000
        }
        return {callsign:p.callsign,runway,eta,wake:p.wake,valid:(currentDestination||retainedTiming||independentDestination)&&(e.mode??old?.mode??'sequenced')==='sequenced'&&old?.state!==4&&!old?.lost&&!old?.motionTiming?.held&&!old?.routeTimingQuarantined&&!old?.missedRecovery&&old?.landingEtaAvailable!==false&&!p.topskyMissedApproach&&p.groundspeed>=60&&p.altitude>=350&&(p.positionAgeSeconds??0)<=15&&p.speedDataValid!==false&&(!p.routeProblem||independentDestination)}
    }):[]
    const trafficModes=automaticTraffic?updateTrafficModes(demand,RUNWAYS.filter(r=>r.startsWith('ESSA/')),now,previous?.trafficModes??{},{intervalSeconds:(leader,follower,at)=>{
        const cfg=effectiveConfig(config,at)
        return Math.max(cfg.rates[follower.runway],leader?wakeInterval(leader.wake??'?',follower.wake??'?',follower.runway,cfg):0)
    }}):undefined
    const flights: EngineFlight[] = []
    const provisionalTimings=new Set<string>()
    const shortcutRefreshes=new Set<string>()
    const diagnostics: string[] = []
    for (const p of predictions) {
        const old = oldByCallsign.get(p.callsign)
        let e = edits[p.callsign] || {}
        const bufferMode=config.timingModel==='euroscope-buffer'&&input.source!=='DEMO'&&!manualCalls.has(p.callsign)
        const goAround=goAroundObservation(p,old,now)
        const manualProfile=bufferMode?e.arrivalProfile:undefined
        const acceptedProfile=old?.euroscopeBaseline?.arrivalProfile??(old?.euroscopeBaseline?.landingMethod==='arrival-profile'?old.arrivalProfile:undefined)
        const profileSelectionChanged=bufferMode&&acceptedProfile!==manualProfile&&(!!manualProfile||!!acceptedProfile)
        const motion=bufferMode?motionTiming(p,old,now):undefined
        if(profileSelectionChanged&&motion?.held&&old){
            // Keep the pending selection, but wait for moving data before its
            // associated Recompute can replace an accepted allocation.
            e={...e,recomputeAt:old.recomputedAt}
            edits={...edits,[p.callsign]:e}
        }
        const modelRebase=bufferMode?!!old&&!old.euroscopeBaseline&&!old.issue:config.predictionMode!=='euroscope'&&old&&old.state<=1&&e.target===undefined&&!['star-distance','vector-profile','final-position'].includes(old.predictionSource??'')&&input.source!=='DEMO'&&!manualCalls.has(p.callsign)
        let recompute = !!profileSelectionChanged&&!motion?.held || !!modelRebase || (e.recomputeAt || 0) > (old?.recomputedAt || 0)
        let resumed=!!old && old.mode!=='sequenced' && (e.mode||'sequenced')==='sequenced'
        const firstSeen = old?.firstSeen ?? now
        const editedOrder=e.order!==undefined&&(!old||freshEdit(p.callsign))?e.order:old?.order
        let runway = e.runway || (p.runway?`${p.arrival}/${p.runway}`:currentConfig.active.find(r=>r.startsWith('ESSA/'))||`${p.arrival}/`)
        const assignedRunwayChanged=old?.euroscopeRunway!==undefined&&old.euroscopeRunway!==p.runway
        const sdkRunwayExplicit=assignedRunwayChanged||old?.sdkRunwayExplicit===true&&old.euroscopeRunway===p.runway
        // A shared planned change can already have assigned this aircraft to
        // the future runway while the SDK still reports the previous one.
        // Re-reading that unchanged SDK value is not a reverse reassignment.
        const retainedAutomatic=!!old&&old.runwaySource==='active'&&old.euroscopeRunway===p.runway&&e.runway===undefined&&!sdkRunwayExplicit
        if(retainedAutomatic)runway=`${old.arrival}/${old.runway}`
        // An individual assignment can use any supported runway, independently
        // of its ARR/DEP flags. An unchanged normal assignment still waits when
        // the shared bank changes before EuroScope updates that aircraft.
        const individuallyAssigned=(r:string)=>RUNWAYS.includes(r)&&(e.runway===r||r===`${p.arrival}/${p.runway}`&&
            (!old||!!old.issue||sdkRunwayExplicit||old.secondaryRunwayAccepted===true&&old.runway===p.runway))
        const assignmentAvailable=currentConfig.active.includes(runway)||individuallyAssigned(runway)
        // The SDK assignment and shared runway plan can arrive in either order.
        // Keep the accepted queue intact until both confirm the new runway.
        const acceptedRunway=old?`${old.arrival}/${old.runway}`:undefined
        const capturedRunway=old?.euroscopeBaseline?.runway??acceptedRunway
        const transitionEligible=bufferMode&&!!old?.euroscopeBaseline&&old.mode==='sequenced'&&old.state!==4&&!old.issue&&e.runway===undefined&&!retainedAutomatic
        const establishedAirborne=!!old?.euroscopeBaseline&&old.state!==4&&old.mode==='sequenced'&&now-old.lastSeen<=15000
        const usableEuroScope=p.groundspeed>=60&&(p.altitude>=350||establishedAirborne&&p.altitude>=-100)&&(p.positionAgeSeconds??0)<=15&&Number.isFinite(p.landingSeconds)&&p.landingSeconds>=0&&p.landingSeconds<=14400&&p.route.length>0
        const confirmedRunwayChange=transitionEligible&&runway!==capturedRunway&&assignmentAvailable&&usableEuroScope&&p.landingSeconds>0
        const obsoleteApproach=transitionEligible&&usableEuroScope&&assignmentAvailable&&
            runway===`${p.arrival}/${p.runway}`&&p.route.some(point=>point.name===`SA${p.runway}`)&&
            old.amanRoute?.some(point=>/^SA(01L|01R|08|19L|19R|26)$/.test(point.name)&&point.name!==`SA${p.runway}`)
        const waitingRunwayChange=transitionEligible&&!confirmedRunwayChange&&
            (runway!==acceptedRunway||!assignmentAvailable)
        const priorTransition=old?.runwayTransition
        const cohortPending=priorTransition&&previous?.flights.some(f=>f.runwayTransition?.pending&&f.runwayTransition.from===priorTransition.from&&f.runwayTransition.to===priorTransition.to)
        const runwayTransition=waitingRunwayChange||confirmedRunwayChange?{
            from:priorTransition?.pending?priorTransition.from:acceptedRunway!,to:runway!==acceptedRunway?runway:currentConfig.active[0],
            order:e.order!==undefined&&freshEdit(p.callsign)?e.order:priorTransition?.pending?priorTransition.order:old!.order,pending:waitingRunwayChange
        }:!priorTransition?.pending&&cohortPending&&!freshEdit(p.callsign)?priorTransition:undefined
        if(waitingRunwayChange){runway=acceptedRunway!;recompute=false}
        const predictionConfig=windConfig({...currentConfig,timingModel:bufferMode?'euroscope-buffer':'performance',predictionMode:bufferMode?'euroscope':input.source==='DEMO'||manualCalls.has(p.callsign)?'euroscope':currentConfig.predictionMode??'star'},p.arrival,winds,now)
        const geometry=()=>input.runways?.[runway]??(runway===`${p.arrival}/${p.runway}`?p.threshold:undefined)??routeRunwayGeometry({...p,runway:runway.split('/')[1]})??(predictionConfig.predictionMode==='star'||manualProfile?STAR_RUNWAYS[runway.split('/')[1]]:undefined)
        let threshold=geometry()
        const requeued=!!e.requeueAt && (e.target??old?.sta??0)>now && (e.recomputeAt||0)<=e.requeueAt
        let prediction=correctedPrediction({...p,arrivalProfile:e.arrivalProfile??p.arrivalProfile,runway:runway.split('/')[1],threshold},predictionConfig,old,now)
        let automaticFuture=retainedAutomatic&&!!config.pending&&config.pending.at>now&&config.pending.active.includes(runway)
        if(e.runway===undefined&&!sdkRunwayExplicit&&!old?.secondaryRunwayAccepted&&!waitingRunwayChange){
            const basis=e.target??(!recompute&&old?.mode==='sequenced'&&old.state>=1?old.sta:now+ms(prediction.seconds))
            const desired=effectiveConfig(config,Math.max(now,basis)).active.find(r=>r.startsWith('ESSA/'))
            const plannedChange=!!config.pending&&config.active.includes(`${p.arrival}/${p.runway}`)
            const immediateChange=!!old&&!old.issue&&old.runway===p.runway&&old.euroscopeRunway===p.runway&&!currentConfig.active.includes(runway)
            const existingAutomatic=old?.runwaySource==='active'&&!old.issue&&old.euroscopeRunway===p.runway
            if(desired&&desired!==runway&&(plannedChange||immediateChange||existingAutomatic)){
                runway=desired;threshold=geometry();automaticFuture=!!config.pending&&config.pending.at>now&&config.pending.active.includes(runway)
                prediction=correctedPrediction({...p,arrivalProfile:e.arrivalProfile??p.arrivalProfile,runway:runway.split('/')[1],threshold},predictionConfig,old,now)
            }
        }
        if(resumed||requeued||e.mode==='missed'||e.mode==='removed'||e.mode==='desequenced')delete feederPassages[p.callsign]
        const memory=feederPassages[p.callsign],feederMemory=memory?.arrival===p.arrival&&memory.departure===p.departure?memory:undefined
        const profileBlocked=e.mode==='missed'||p.topskyMissedApproach||resumed&&old?.mode==='missed'||!!old?.missedRecovery||old?.landingEtaAvailable===false||old?.state===4||bufferMode&&goAround.confirmed||!!e.recoveryEntry&&!old?.recoveryRoute?.completed
        const manualPlan=bufferMode?manualArrivalProfile({...p,runway:runway.split('/')[1],threshold},predictionConfig,manualProfile,resumed||requeued?undefined:old,now,!!profileBlocked):undefined
        if(manualPlan?.prediction)prediction={...prediction,...manualPlan.prediction,source:'star-distance'}
        if(manualPlan?.error)prediction={...prediction,error:manualPlan.error}
        const resetProfileFeeder=profileSelectionChanged&&!old?.passedFeeder
        const feederObservation=manualPlan?.observation??(bufferMode?observedFeeder(p,resumed||requeued||resetProfileFeeder?undefined:old,now,config,resumed||requeued||resetProfileFeeder?undefined:feederMemory):undefined)
        const bypassedFeeder=bufferMode&&e.etaFfOverride===undefined&&
            (feederObservation?.source==='bypassed'||!!old?.feederGuidanceBypassed&&old.ff===feederObservation?.feeder&&!resumed&&!requeued&&
                (feederObservation?.passed||feederObservation?.available===false))
        if(feederObservation)prediction={...prediction,feeder:feederObservation.feeder,feederSeconds:feederObservation.seconds,passedFeeder:feederObservation.passed}
        const modelFeederSeconds=prediction.feederSeconds??p.route.find(r=>r.seconds>=0&&FEEDERS.some(g=>g.airport===p.arrival&&(g.fixes as readonly string[]).includes(r.name)))?.seconds??prediction.seconds-(config.defaultFeederMinutes??15)*60
        const manualFeederShift=e.etaFfOverride!==undefined&&!prediction.passedFeeder&&!old?.passedFeeder?e.etaFfOverride-(now+ms(modelFeederSeconds)):0
        const bufferFlight={...p,...(feederObservation?{route:feederObservation.feeder?[{name:feederObservation.feeder,seconds:feederObservation.seconds}]:[]}: {})}
        const feederBufferMinutes=euroscopeFeederBufferMinutes(bufferFlight,config,resumed||requeued?undefined:old)
        const resumedMissed=resumed&&old?.mode==='missed'
        const airborneAgain=previous?.grounded?.[p.callsign]!==undefined&&!old?.landingStopped&&e.landedAt===undefined&&p.altitude>=500&&p.groundspeed>=60&&(p.verticalSpeed??0)>300&&(p.positionAgeSeconds??0)<=15
        const recoveryContext=!!resumedMissed||airborneAgain||!!old?.missedRecovery||old?.landingEtaAvailable===false||!!e.recoveryEntry&&!old?.recoveryRoute?.completed||bufferMode&&goAround.confirmed
        const cachedNeutral=neutralCache.get(p.callsign)
        let landingPrediction=bufferMode?(cachedNeutral?.runway===runway&&!recoveryContext&&!resumed&&!requeued?cachedNeutral.prediction:predictLanding({...p,runway:runway.split('/')[1],threshold},predictionConfig,feederBufferMinutes,resumed||requeued||recoveryContext||old?.state===4?undefined:old?.trafficNeutralPrediction??old?.landingPrediction,now)):undefined
        if(manualPlan?.landing)landingPrediction=manualPlan.landing
        const trafficNeutralPrediction=landingPrediction
        const trafficSignature=automaticTraffic?trafficRouteSignature({...p,runway:runway.split('/')[1]}):undefined
        let trafficRouteOverride=automaticTraffic&&old?.trafficRouteOverride?.signature===trafficSignature&&
            !profileSelectionChanged&&!confirmedRunwayChange&&!resumed&&!requeued&&!recoveryContext?old?.trafficRouteOverride:undefined
        let trafficProfile:TrafficProfileAssumption|undefined
        if(automaticTraffic&&landingPrediction&&!trafficRouteOverride&&!profileBlocked&&!recoveryContext&&!motion?.held&&!waitingRunwayChange){
            // Later phases keep their accepted assumption until Recompute;
            // observed directs/final geometry still override that assumption.
            const mode=old&&old.state>=2&&!recompute&&old.trafficProfile?old.trafficProfile.mode:trafficModes?.[runway]?.mode??'medium'
            const adjusted=trafficProfilePrediction({...p,arrivalProfile:manualProfile??p.arrivalProfile,runway:runway.split('/')[1],threshold},predictionConfig,landingPrediction,mode,{passedFeeder:feederObservation?.passed??old?.passedFeeder,feeder:feederObservation?.feeder??old?.ff,highDownwindNm:config.trafficHighDownwindNm??4})
            landingPrediction={...adjusted.prediction,trafficProfile:adjusted.assumption};trafficProfile=adjusted.assumption
        }
        const usableArrival=usableEuroScope||!!manualPlan?.landing
        let recoveryRoute=old?.recoveryRoute
        const observedApproach=bufferMode&&usableRecoveryApproach({...p,runway:runway.split('/')[1],threshold},landingPrediction!)
        const useObserved=observedApproach&&(landingPrediction!.establishedFinal||!!old?.recoveryRoute?.passedAt&&p.route.some(q=>q.seconds>=0&&q.name!==p.arrival&&!/^SA\d/.test(q.name)))
        const manualRecovery=bufferMode&&e.recoveryEntry&&!useObserved?recoveryEntryPrediction({...p,runway:runway.split('/')[1],threshold},predictionConfig,e.recoveryEntry,old?.recoveryRoute,now):undefined
        if(manualRecovery){landingPrediction=manualRecovery.prediction;recoveryRoute=manualRecovery.state;prediction={...prediction,seconds:landingPrediction.seconds,passedFeeder:true}}
        else if(useObserved&&recoveryRoute)recoveryRoute={...recoveryRoute,completed:true}
        const freshNewApproach=bufferMode?!!manualRecovery||observedApproach:prediction.seconds>(config.frozenMinutes*60+60)&&p.groundspeed>=60&&p.altitude>=350&&(p.positionAgeSeconds??0)<=15
        const waitingRecovery=bufferMode&&recoveryContext&&!freshNewApproach
        const recoveredApproach=bufferMode&&old?.landingEtaAvailable===false&&!waitingRecovery
        const recoveryStartedAt=bufferMode&&recoveryContext?(!old?.missedRecovery&&old?.landingEtaAvailable!==false?now:old?.recoveryStartedAt??now):old?.recoveryStartedAt
        if(recoveryStartedAt&&(e.changedAt??0)<=recoveryStartedAt&&(e.requeueAt??0)<=recoveryStartedAt){
            e={...e,target:undefined,order:undefined,closurePosition:undefined,swapAt:undefined,targetKind:'sequence'}
            edits={...edits,[p.callsign]:e}
        }
        const recoveryManualSlot=waitingRecovery&&requeued&&e.target!==undefined&&(e.requeueAt??0)>(recoveryStartedAt??0)
        if(recoveredApproach){resumed=true;recompute=true}
        // A newly observed explicit shortcut replaces the accepted automatic
        // forecast. Allocate it just like Recompute, without fabricating a
        // controller command or changing manual targets/holds/protected phases.
        const shortcutIndex=p.direct?p.route.findIndex(q=>q.name===p.direct&&q.seconds>=0):-1
        const confirmedDirect=!!p.direct&&p.direct!==old?.direct&&shortcutIndex>=0&&!p.routeProblem&&!p.assignedHeading&&
            Number.isFinite(p.latitude)&&Number.isFinite(p.longitude)&&Number.isFinite(p.heading)&&
            Number.isFinite(p.route[shortcutIndex].latitude)&&Number.isFinite(p.route[shortcutIndex].longitude)&&
            headingDifference(p.heading!,bearingBetween(p as GeoPoint,p.route[shortcutIndex] as GeoPoint))<=45
        const shortcut=bufferMode&&!recompute&&old?.state===1&&old.mode==='sequenced'&&old.runway===runway.split('/')[1]&&
            !old.passedFeeder&&!old.missedRecovery&&!old.initialProfile?.pending&&!motion?.held&&!p.topskyHoldingPoint&&!old.topskyHoldingPoint&&
            !waitingRecovery&&!waitingRunwayChange&&!p.routeProblem&&!p.assignedHeading&&(p.positionAgeSeconds??0)<=15&&p.speedDataValid!==false&&
            !!p.direct&&p.direct!==(old.euroscopeBaseline?.direct??old.initialTimingEvidence?.input.direct??old.direct)&&shortcutIndex>=0&&Number.isFinite(p.heading)&&
            Number.isFinite(p.route[shortcutIndex].latitude)&&Number.isFinite(p.route[shortcutIndex].longitude)&&
            headingDifference(p.heading!,bearingBetween(p as GeoPoint,p.route[shortcutIndex] as GeoPoint))<=45&&
            ['aircraft-profile','route-slowdown'].includes(landingPrediction?.method??'')&&
            now+ms(landingPrediction!.seconds)<(old.planningEta??old.eta)-60000&&
            e.target===undefined&&!explicitOrder(e)&&!e.slotBefore&&!e.slotAfter&&!e.closurePosition&&!old.reorderTiming
        if(shortcut){recompute=true;shortcutRefreshes.add(p.callsign)}
        let selectedBufferMinutes=(landingPrediction?.correctionSeconds??0)/60
        let liveEuroscopeEta=bufferMode&&usableEuroScope?now+ms(landingPrediction!.rawSeconds):undefined
        const profileHandover=bufferMode&&!waitingRecovery?initialProfileHandover(p,old,e,landingPrediction!,now,recompute||resumed||confirmedRunwayChange,!motion?.held,motion?.reliable,recompute||resumed?'controller':'runway'):undefined
        const rawProfileFeeder=manualPlan?.landing?p.route.find(point=>point.name===manualPlan.observation?.feeder&&Number.isFinite(point.seconds)&&point.seconds>=0):undefined
        let liveEuroscopeEtaFf=bufferMode?manualPlan?.landing?(rawProfileFeeder?now+ms(rawProfileFeeder.seconds):undefined):e.etaFfOverride??now+ms(modelFeederSeconds):undefined
        // Physical passage and explicit controller overrides take precedence.
        // Profile timing already includes the descent/slowdown; do not add a
        // second fixed buffer or feed the assigned instruction back into ETA.
        const profileFeeder=landingPrediction?.routeTiming?.feeder
        const useProfileFeeder=profileFeeder&&!feederObservation?.passed&&profileFeeder.name===feederObservation?.feeder&&e.etaFfOverride===undefined
        let liveBufferedEtaFf=manualPlan?.landing?e.etaFfOverride??now+ms(modelFeederSeconds):liveEuroscopeEtaFf===undefined?undefined:feederObservation?.source==='holding'&&e.etaFfOverride===undefined?now+ms(feederObservation.seconds):feederObservation?.available===false&&e.etaFfOverride===undefined?old?.etaFf??old?.euroscopeBaseline?.etaFf??liveEuroscopeEtaFf:feederObservation?.source==='track'&&e.etaFfOverride===undefined?now+ms(feederObservation.seconds):useProfileFeeder?now+ms(profileFeeder.seconds):liveEuroscopeEtaFf+ms(feederBufferMinutes*60)
        let liveBufferedEta=!bufferMode||waitingRecovery||!usableArrival?undefined:now+ms(landingPrediction!.seconds)
        const guardFeeder=feederObservation?.feeder??prediction.feeder??p.route.find(point=>point.name===old?.ff&&point.seconds>=0)?.name
        const checkFeeder=!!guardFeeder&&old?.ff===guardFeeder&&!old.passedFeeder&&!feederObservation?.passed&&
            !prediction.passedFeeder&&feederObservation?.available!==false&&e.etaFfOverride===undefined
        const feederEvidence=feederObservation?.source==='track'||!!useProfileFeeder
        const headingClearance=(p.assignedHeading??0)>0&&p.assignedHeading!==old?.assignedHeading&&landingPrediction?.method==='retained-slowdown'
        const timingTransition=!!confirmedRunwayChange||!!profileHandover?.ready||confirmedDirect||headingClearance||
            !!landingPrediction?.establishedFinal&&!old?.landingPrediction?.establishedFinal||
            !!old?.trafficRouteOverride&&!trafficRouteOverride&&trafficNeutralPrediction?.method==='aircraft-profile'
        const feederTiming={etaFf:liveBufferedEtaFf??e.etaFfOverride??now+ms(modelFeederSeconds),rawEtaFf:liveEuroscopeEtaFf,
            ...(e.etaFfOverride===undefined&&feederObservation?.available===false?{feederUnavailable:true}:{})}
        // A workbook path assumption must not conceal a discontinuity in the
        // actual retained route. Keep its independent trusted neutral reference.
        const neutralOld=automaticTraffic&&old&&(old.trafficNeutralEta!==undefined||!old.trafficProfile)?{
            ...old,routeTimingGuard:old.trafficNeutralGuard??(!old.trafficProfile?old.routeTimingGuard:undefined),
            landingPrediction:old.trafficNeutralPrediction??old.landingPrediction,
            liveBufferedEta:old.trafficNeutralEta??old.liveBufferedEta,lastTrustedEta:old.trafficNeutralEta??old.lastTrustedEta,
            eta:old.trafficNeutralEta??old.eta}:undefined
        const neutralGuard=automaticTraffic&&trafficNeutralPrediction?guardRouteTiming({...p,runway:runway.split('/')[1]},neutralOld,
            {eta:now+ms(trafficNeutralPrediction.seconds),rawEta:liveEuroscopeEta,...feederTiming},trafficNeutralPrediction.method,now,
            {enabled:!manualCalls.has(p.callsign)&&bufferMode&&!manualPlan?.landing&&!profileBlocked&&!recoveryContext,
                reset:recompute||!old?.euroscopeBaseline||resumed||requeued||old?.state===4||e.mode!==undefined&&e.mode!=='sequenced',
                transition:timingTransition,held:!!motion?.held,holding:!!p.topskyHoldingPoint,available:usableArrival,checkFeeder,feederEvidence}):undefined
        if(neutralGuard?.landingChanged&&neutralGuard.event?.id.endsWith(':confirmed')&&trafficNeutralPrediction){
            trafficRouteOverride={signature:trafficSignature!,at:now}
            trafficProfile=undefined;landingPrediction=trafficNeutralPrediction
            liveBufferedEta=now+ms(landingPrediction.seconds);selectedBufferMinutes=landingPrediction.correctionSeconds/60
        }
        let routeGuard=guardRouteTiming({...p,runway:runway.split('/')[1]},old,
            {eta:liveBufferedEta??now+ms(prediction.seconds)+manualFeederShift,rawEta:liveEuroscopeEta,...feederTiming},landingPrediction?.method,now,
            {enabled:!manualCalls.has(p.callsign)&&(bufferMode||prediction.source==='route'||old?.issue===ROUTE_JUMP_ISSUE),
                reset:!!trafficProfile&&!!old?.trafficProfile&&trafficProfile.mode!==old.trafficProfile.mode||recompute||bufferMode&&!old?.euroscopeBaseline||resumed||requeued||recoveryContext||old?.state===4||e.mode!==undefined&&e.mode!=='sequenced',
                transition:timingTransition||!!neutralGuard?.accepted&&!!trafficRouteOverride,held:!!motion?.held,holding:!!p.topskyHoldingPoint,
                available:bufferMode?usableArrival:(p.positionAgeSeconds??0)<=15,checkFeeder,feederEvidence})
        if(neutralGuard?.quarantined&&old){
            const adapted=old.routeTimingGuard?.trusted??{eta:old.liveBufferedEta??old.lastTrustedEta??old.eta,etaFf:old.liveBufferedEtaFf??old.etaFf,rawEta:old.liveEuroscopeEta,rawEtaFf:old.liveEuroscopeEtaFf}
            routeGuard={...routeGuard,state:routeGuard.quarantined?routeGuard.state:old.routeTimingGuard??routeGuard.state,quarantined:true,pair:adapted,event:neutralGuard.event}
        }else if(neutralGuard?.event&&neutralGuard.accepted&&trafficRouteOverride)routeGuard={...routeGuard,event:neutralGuard.event}
        if(routeGuard.quarantined){
            if(bufferMode&&usableArrival){
                liveBufferedEta=routeGuard.pair.eta;liveBufferedEtaFf=e.etaFfOverride??routeGuard.pair.etaFf
                liveEuroscopeEta=routeGuard.pair.rawEta??old?.liveEuroscopeEta;liveEuroscopeEtaFf=routeGuard.pair.rawEtaFf??old?.liveEuroscopeEtaFf
                landingPrediction=old?.landingPrediction??landingPrediction
            }
            prediction={...prediction,seconds:Math.max(0,(routeGuard.pair.eta-now)/1000),
                ...(!bufferMode?{feeder:prediction.feeder??old?.ff,feederSeconds:(routeGuard.pair.etaFf-now)/1000}:{})}
        }
        const repairLegacyBaseline=bufferMode&&old?.issue===ROUTE_JUMP_ISSUE&&(routeGuard.legacyCleared||routeGuard.accepted)
        const captureBaseline=bufferMode&&!motion?.held&&!waitingRecovery&&usableArrival&&!routeGuard.quarantined&&
            (landingPrediction!.rawSeconds>0||['aircraft-profile','final-position','recovery-iaf','arrival-profile'].includes(landingPrediction!.method)&&landingPrediction!.seconds>0)&&
            (!old?.euroscopeBaseline||profileSelectionChanged||recompute||resumed||confirmedRunwayChange||profileHandover?.ready&&(old?.state===1||(old?.state??0)===0&&(profileHandover.state?.reason==='climb')&&(landingPrediction!.routeTiming?.feeder?.seconds??Infinity)<=config.stableMinutes*60&&now-firstSeen>=config.unstableSeconds*1000))
        let euroscopeBaseline=bufferMode?(captureBaseline?{at:now,direct:p.direct??'',runway:p.runway?`${p.arrival}/${p.runway}`:runway,eta:liveBufferedEta!+manualFeederShift,rawEta:liveEuroscopeEta!,etaFf:liveBufferedEtaFf!,rawEtaFf:liveEuroscopeEtaFf,feederBuffered:true,bufferMinutes:selectedBufferMinutes,feederBufferMinutes:manualPlan?.landing?0:useProfileFeeder?(liveBufferedEtaFf!-liveEuroscopeEtaFf!)/60000:feederBufferMinutes,groundspeed:p.groundspeed,...(manualProfile?{arrivalProfile:manualProfile}:{}),landingReference:landingPrediction!.reference,landingMethod:landingPrediction!.method}:profileSelectionChanged&&!motion?.held?undefined:old?.euroscopeBaseline&&!old.euroscopeBaseline.feederBuffered?{...old.euroscopeBaseline,etaFf:old.euroscopeBaseline.etaFf+ms((old.euroscopeBaseline.feederBufferMinutes??old.euroscopeBaseline.bufferMinutes)*60),rawEtaFf:old.euroscopeBaseline.etaFf,feederBuffered:true}:old?.euroscopeBaseline):undefined
        if(repairLegacyBaseline&&euroscopeBaseline){
            // The old blocking error could store the offending baseline before
            // rejecting it. Restore timing history without inventing an edit.
            const pair=routeGuard.pair
            euroscopeBaseline={...euroscopeBaseline,at:now,eta:pair.eta,etaFf:pair.etaFf,rawEta:pair.rawEta??pair.eta,rawEtaFf:pair.rawEtaFf}
        }
        const eta = routeGuard.quarantined&&!bufferMode?routeGuard.pair.eta:euroscopeBaseline?.eta??now + ms(prediction.seconds)+manualFeederShift
        const missedRecovery=bufferMode?recoveryContext&&!freshNewApproach:!!resumedMissed||airborneAgain||!!old?.missedRecovery&&!freshNewApproach
        const group = prediction.feeder?FEEDERS.find(g=>g.airport===p.arrival&&g.name===prediction.feeder):(!recompute && !resumed && old?.passedFeeder ? FEEDERS.find(g=>g.airport===p.arrival&&g.id===old.feederId) : undefined) ?? FEEDERS.find(g => g.airport === p.arrival && p.route.some(r => g.fixes.some(f => f === r.name)))
        const feederPoint = prediction.feederSeconds!==undefined?(prediction.passedFeeder?undefined:{name:prediction.feeder!,seconds:prediction.feederSeconds}):group && p.route.find(r => group.fixes.some(f => f === r.name) && r.seconds >= 0)
        const feederHolding=feederObservation?.source==='holding'
        const retainedEntry=!feederHolding&&!!old?.passedFeeder&&(!bufferMode||old.bufferedFeederVerified)&&!requeued&&!resumed&&(prediction.feeder?old.ff===prediction.feeder:old.feederId===group?.id)
        const localTma=!bypassedFeeder&&!feederHolding&&(!manualProfile||!!prediction.passedFeeder)&&bufferMode&&p.arrival==='ESSA'&&(recompute||old?.tmaEntryAccepted||!prediction.feeder&&p.departure==='ESSB')&&
            (p.positionAgeSeconds??0)<=15&&p.groundspeed>=60&&p.altitude>=350&&p.altitude<=12000&&
            !!threshold&&Number.isFinite(p.latitude)&&Number.isFinite(p.longitude)&&distanceNm(p as GeoPoint,threshold)<25&&
            !!landingPrediction&&Number.isFinite(landingPrediction.seconds)&&landingPrediction.seconds>0&&usableEuroScope&&!waitingRecovery
        const passed = localTma||retainedEntry||(prediction.passedFeeder??(!!group&&!feederPoint))
        const ffSeconds = passed?-1:prediction.feederSeconds??feederPoint?.seconds??prediction.seconds-(config.defaultFeederMinutes??15)*60
        const etaFf = passed && old ? old.etaFf : bufferMode?liveBufferedEtaFf!:e.etaFfOverride??now + ms(ffSeconds)
        const feederEtaAvailable=e.etaFfOverride!==undefined?true:feederObservation?.available
        const phaseFeederSeconds=localTma?-1:bufferMode&&!passed?(feederEtaAvailable===false?Infinity:(etaFf-now)/1000):ffSeconds
        const protectedTma=!!old && passed && !recompute && !requeued && old.mode==='sequenced'
        const futureChoice=config.pending&&config.pending.at>now&&(config.pending.active.includes(runway)||config.pending.departureRunway===runway)&&!currentConfig.active.includes(runway)&&(currentConfig.departureRunway!==runway||automaticFuture||old?.runwayAvailableFrom===config.pending.at&&old.runway===runway.split('/')[1])
        const runwayAvailableFrom=futureChoice&&(automaticFuture||e.runway===runway||sdkRunwayExplicit||old?.runwayAvailableFrom===config.pending!.at&&old.runway===runway.split('/')[1])?config.pending!.at:undefined
        const runwayPlan=effectiveConfig(config,Math.max(e.target??eta,runwayAvailableFrom??0))
        const secondaryRunwayAccepted=!waitingRunwayChange&&!runwayPlan.active.includes(runway)&&individuallyAssigned(runway)
        const independent=predictionConfig.predictionMode==='star'||!!manualPlan?.landing
        let issue = prediction.error || (bufferMode&&!euroscopeBaseline?'Awaiting usable airborne EuroScope ETA':'') || (bufferMode||independent||protectedTma||prediction.source==='vectoring'?'':p.routeProblem||'')
        if (!RUNWAYS.includes(runway)) issue = 'No valid assigned arrival runway'
        else if (!runwayPlan.active.includes(runway)&&!secondaryRunwayAccepted&&!waitingRunwayChange) issue = 'Assigned runway is not active at its planned arrival time'
        else if (!prediction.error && !independent && ((!missedRecovery && !requeued && !protectedTma && p.landingSeconds < 0) || (!protectedTma && p.landingSeconds > 14400))) issue = 'Invalid destination route prediction'
        else if (!prediction.error && !independent && !missedRecovery && !requeued && !protectedTma && feederPoint && feederPoint.seconds > p.landingSeconds) issue = 'Feeder prediction is after destination'
        else if(old?.issue===ROUTE_JUMP_ISSUE&&!routeGuard.legacyCleared&&!routeGuard.accepted&&!recompute)issue=ROUTE_JUMP_ISSUE
        if(waitingRecovery&&issue==='Awaiting usable airborne EuroScope ETA')issue=''
        const final=threshold&&Number.isFinite(p.latitude)&&Number.isFinite(p.longitude)?finalPosition(p as GeoPoint,threshold):undefined
        const surfaceVertical=(p.verticalSpeed??0)<300
        const surface=surfacePosition(p,landingGeometry)
        const runwayRoll=!!surface&&p.altitude>=-100&&p.altitude<200&&p.groundspeed>=0&&p.groundspeed<180&&surfaceVertical
        const stoppedOnRunway=!!surface&&p.groundspeed<=40&&p.groundspeed>=0&&p.altitude>=-100&&p.altitude<200&&
            (p.positionAgeSeconds??0)<=15&&!!old&&(old.state>=2||old.missedRecovery===true||old.landingPrediction?.establishedFinal===true)&&
            (p.verticalSpeed??0)<300
        const groundCandidate=(runwayRoll||p.distanceNm>=0 && p.distanceNm<1 && p.groundspeed>=0 && p.groundspeed<60 && p.altitude>=-100 && p.altitude<(p.arrival==='ESSA'?350:250)) && (p.positionAgeSeconds??0)<=15
        const groundCandidateSince=groundCandidate ? old?.landingRunway===surface?.runway?old?.groundCandidateSince??now:now : undefined
        const priorGround=previous?.grounded?.[p.callsign]
        const rememberedGround=priorGround!==undefined&&p.altitude<350&&(p.positionAgeSeconds??0)<=15&&(e.recomputeAt||0)<=priorGround&&(e.requeueAt||0)<=priorGround
        const physicalLanded=stoppedOnRunway||!!old?.landingStopped||rememberedGround||groundCandidate && (now-groundCandidateSince!>=5000 || (!old && p.groundspeed<5))
        const verifiedRollout=stoppedOnRunway||runwayRoll&&groundCandidateSince!==undefined&&now-groundCandidateSince>=5000
        const terminated=input.terminatedCallsigns?.includes(p.callsign)===true
        const landed=terminated||!requeued && ((e.mode||'sequenced')!=='missed'||verifiedRollout) && (!!e.landedAt || ((!missedRecovery||verifiedRollout)&&physicalLanded) || (old?.state===4 && !airborneAgain && !recompute && !resumed))
        if (landed) issue = ''
        const phasePredictionSeconds=bufferMode&&recoveryStartedAt&&!waitingRecovery?landingPrediction!.seconds:prediction.seconds
        const assignedSeconds=Math.max(e.target!==undefined?(e.target-now)/1000:!recompute&&old?.mode==='sequenced'?(old.sta-now)/1000:phasePredictionSeconds,((runwayAvailableFrom??now)-now)/1000)
        const phaseSeconds=e.target!==undefined?assignedSeconds:Math.max(phasePredictionSeconds,assignedSeconds)
        const trustedPhaseOld=bufferMode&&old&&old.passedFeeder&&!old.bufferedFeederVerified&&!passed&&e.target===undefined?{...old,state:0,passedFeeder:false}:old
        const phaseOld=trustedPhaseOld?.state===3&&assignedSeconds>(config.frozenMinutes+(freshEdit(p.callsign)?0:1))*60?{...trustedPhaseOld,state:2}:trustedPhaseOld
        const manualRunwayChange=!!old&&e.runway!==undefined&&old.runway!==runway.split('/')[1]
        const retainSequencePhase=!!old&&old.state>=1&&old.state<=3&&e.sequenceAt!==undefined&&e.sequenceAt===e.recomputeAt&&e.sequenceAt>old.recomputedAt
        const retainRunwayPhase=waitingRunwayChange||(confirmedRunwayChange||manualRunwayChange)&&(old?.state??0)>=1
        // A controller's Recompute accepts the current observation immediately;
        // a reconnected aircraft must not wait out its new-flight timer again.
        const verifiedTmaEntry=bufferMode&&passed&&feederObservation?.passed===true&&
            FEEDERS.some(group=>group.airport===p.arrival&&(group.fixes as readonly string[]).includes(feederObservation.feeder??''))&&
            Number.isFinite(p.verticalSpeed??0)&&(p.verticalSpeed??0)<=300&&!feederHolding&&!waitingRecovery&&!missedRecovery&&!p.topskyMissedApproach&&
            !motion?.held&&!routeGuard.quarantined&&usableArrival&&p.speedDataValid!==false&&(p.positionAgeSeconds??0)<=15&&
            Number.isFinite(p.latitude)&&Number.isFinite(p.longitude)&&p.altitude>=350&&p.groundspeed>=60&&
            (p.altitude<5000||p.groundspeed>=100||p.wake==='L'||p.wake==='?')
        // A fresh position proving feeder passage already establishes entry.
        // A new shared snapshot must not restart an upstream settling timer.
        const phaseAge=recompute&&!modelRebase||verifiedTmaEntry?config.unstableSeconds:(now-firstSeen)/1000
        // A direct can remove the feeder crossing estimate while leaving a valid
        // landing estimate. Missing feeder timing cannot undo an accepted phase;
        // it also cannot promote a new or Unstable flight or prove feeder passage.
        const retainUnavailableFeederPhase=bufferMode&&feederEtaAvailable===false&&!resumed&&!requeued
        const provisionalClimb=profileHandover?.state?.pending&&profileHandover.state.reason==='climb'&&!recompute&&!passed&&!localTma&&
            (old?.state??0)<=1&&e.target===undefined&&!explicitOrder(e)&&!feederHolding
        const state = issue ? 0 : landed ? 4 : missedRecovery ? 2 : provisionalClimb ? 0 : (retainRunwayPhase||retainSequencePhase)&&!resumed&&!requeued ? old!.state : e.target!==undefined&&old?.state===0 ? Math.max(1,chooseState(undefined,phaseFeederSeconds,phaseSeconds,config.unstableSeconds,config)) : requeued ? 1 : manualCalls.has(p.callsign)?Math.max(1,chooseState(phaseOld,phaseFeederSeconds,phaseSeconds,config.unstableSeconds,config)):chooseState(recompute&&phaseOld?.state!==3&&!retainUnavailableFeederPhase?undefined:phaseOld, phaseFeederSeconds, phaseSeconds, phaseAge, config)
        const onFinal=!!final && final.along>=0 && final.along<=(config.maxFinalNm??15) && Math.abs(final.cross)<=.4 &&
            Number.isFinite(p.heading)&&headingDifference(p.heading!,threshold!.heading)<=20
        // A bootstrap list is not a stream of newly inserted aircraft. Do not
        // invent ten minutes of delay for final traffic when MASTER starts.
        const established=previous?.flights.some(f=>present.has(f.callsign)&&f.mode==='sequenced'&&!f.lost&&f.state!==4&&
            (edits[f.callsign]?.runway||`${f.arrival}/${f.runway}`)===runway)
        const resumeMinimum=resumed&&old?.mode==='missed'&&e.order===undefined
        const legacyResumeMinimum=old?.minimumArrivalSource===undefined&&!!e.recomputeAt&&!!old&&e.recomputeAt>old.firstSeen&&old.minimumArrival>e.recomputeAt+1000
        const minimumArrivalSource=resumeMinimum?'resume':recompute?undefined:old?.minimumArrivalSource??(legacyResumeMinimum?'resume':'new')
        const releaseEntryMinimum=(passed||localTma)&&!missedRecovery&&minimumArrivalSource!=='resume'
        const minimumArrival = Math.max(runwayAvailableFrom??0,bufferMode&&!resumeMinimum?now:resumeMinimum ? now+ms(config.minimumNewSeconds) :
            recompute||releaseEntryMinimum ? now : old?.minimumArrival ?? now + ms(established&&!onFinal&&!passed?config.minimumNewSeconds:0))
        const landingStamp=old?.state===4?old.sta:rememberedGround?priorGround!:e.landedAt??(physicalLanded?previous?.landings?.filter(l=>l.callsign===p.callsign&&l.time>=(recoveryStartedAt??0)).at(-1)?.time:undefined)??now
        const retainEntryOrder=passed&&old?.passedFeeder&&old?.mode==='sequenced'&&!resumed&&!requeued&&old.runway===runway.split('/')[1]
        if(landed)grounded[p.callsign]=landingStamp
        flights.push({ ...p, arrivalProfile:e.arrivalProfile??p.arrivalProfile,runway:runway.split('/')[1],euroscopeRunway:p.runway,sdkRunwayExplicit,runwaySource:e.runway?'manual':runway!==`${p.arrival}/${p.runway}`?'active':p.runway?'filed':'active',firstSeen, lastSeen: now, initialEta: captureBaseline&&!old?.euroscopeBaseline||old?.issue==='Awaiting usable airborne groundspeed'?eta:old?.initialEta ?? eta, initialEtaFf:captureBaseline&&!old?.euroscopeBaseline?euroscopeBaseline!.etaFf:old?.initialEtaFf??etaFf, eta, etaFf,
            trafficNeutralGuard:neutralGuard?.state,trafficRouteOverride,
            trafficNeutralEta:automaticTraffic?(motion?.held||routeGuard.quarantined?old?.trafficNeutralEta:trafficNeutralPrediction?now+ms(trafficNeutralPrediction.seconds):undefined):undefined,trafficNeutralPrediction:automaticTraffic?(motion?.held||routeGuard.quarantined?old?.trafficNeutralPrediction:trafficNeutralPrediction):undefined,trafficProfile,
            initialProfile:profileHandover?.state,motionTiming:motion?.state,goAroundCandidate:goAround.candidate,routeTimingGuard:routeGuard.state,routeTimingQuarantined:routeGuard.quarantined,feederEtaAvailable,feederObservationSource:e.etaFfOverride!==undefined?'manual':feederObservation?.source,
            euroscopeBaseline,liveEuroscopeEta:waitingRecovery?undefined:liveEuroscopeEta,liveBufferedEta,liveEuroscopeEtaFf,liveBufferedEtaFf,landingPrediction,bufferedFeederVerified:bufferMode,landingEtaAvailable:landed||!waitingRecovery,recoveryStartedAt,recoveryManualSlot:!landed&&recoveryManualSlot,recoveryRoute,
            secondaryRunwayAccepted,runwayTransition,
            runwayAvailableFrom,
            sta: landed ? landingStamp : eta, staFf: landed ? old?.staFf ?? etaFf : etaFf, feeder: group?.name || 'OTHER', feederId: group?.id || '-', ff: feederPoint?.name || (group?.airport==='ESSA'?group.fixes[0]:resetProfileFeeder?undefined:old?.ff) || p.route.find(r=>group?.fixes.some(f=>f===r.name))?.name || '-',
            tmaEntryAccepted:localTma||old?.tmaEntryAccepted,landingStopped:stoppedOnRunway||old?.landingStopped,passedFeeder: passed, groundCandidateSince,landingRunway:surface?.runway??old?.landingRunway,landingDetection:terminated?'termination':landed?e.landedAt?'manual':old?.landingDetection??'surface':undefined, missedRecovery:!landed&&missedRecovery, state, mode: e.mode==='removed'?'removed':terminated||landed&&verifiedRollout?'sequenced':e.mode || 'sequenced', delay: 0, totalDelay: 0,
            // Recompute changes timing, not an established Superstable order.
            // Otherwise the committed merge can put a Stable follower ahead
            // simply because the recomputed leader was given the sentinel rank.
            order: issue==='Awaiting usable airborne groundspeed'?Number.MAX_SAFE_INTEGER:freshOrder(p.callsign)?e.order!:recompute && !modelRebase && !resumed && (old?.state===3||bufferMode&&old?.state===2||retainEntryOrder) ? old!.order : (recompute&&!modelRebase) || resumed ? (requeued ? e.order ?? Number.MAX_SAFE_INTEGER : Number.MAX_SAFE_INTEGER) : editedOrder ?? Number.MAX_SAFE_INTEGER,
            tmaAssignment:!resumed&&!requeued&&old?.runway===runway.split('/')[1]?old?.tmaAssignment:undefined,
            lost: state!==4 && (p.positionAgeSeconds??0)>15, issue, minimumArrival,minimumArrivalSource, slotBefore: e.slotBefore || 0, slotAfter: e.slotAfter || 0,
            recomputedAt: waitingRunwayChange?old!.recomputedAt:e.recomputeAt || old?.recomputedAt || 0, lastTrustedEta:routeGuard.state?.trusted?.eta??(old?.issue===ROUTE_JUMP_ISSUE?old.lastTrustedEta:issue ? old?.lastTrustedEta ?? old?.eta ?? eta : eta),
            trajectory:prediction.trajectory,distanceProfile:prediction.distanceProfile,scheduledBeforeLanding:landed?old?.scheduledBeforeLanding??(old?.state!==4?old?.sta:undefined):undefined,vectorDetection:prediction.vectorDetection,vectorCandidateSince:prediction.vectorCandidateSince,predictionSource:prediction.source,originalLandingSeconds:p.landingSeconds,finalAlongNm:onFinal?final?.along:undefined })
        const emitted=flights.at(-1)!,fix=STAR_FEEDERS[emitted.ff]
        if(old?.initialTimingEvidence&&old.arrival===p.arrival&&old.departure===p.departure&&old.aircraft===p.aircraft)
            emitted.initialTimingEvidence=old.initialTimingEvidence
        else if(captureBaseline&&!old?.euroscopeBaseline&&!issue&&landingPrediction)
            emitted.initialTimingEvidence=timingEvidence({...p,runway:runway.split('/')[1],threshold},predictionConfig,landingPrediction,now,euroscopeBaseline)
        if(routeGuard.event&&!issue){
            appendAutomaticCorrection(automaticCorrections,routeGuard.event)
            if(routeGuard.event.id.endsWith(':retained')&&routeGuard.state?.episode)routeGuard.state.episode.retainedNotified=true
            if(routeGuard.event.id.endsWith(':retained')&&neutralGuard?.state?.episode)neutralGuard.state.episode.retainedNotified=true
        }
        if(p.topskyHighSpeed===true&&p.assignedSpeed===0&&old?.topskyHighSpeed!==true)
            appendAutomaticCorrection(automaticCorrections,{id:`speed:${p.callsign}:${firstSeen}:${now}`,callsign:p.callsign,at:now,kind:'speed-flag',detail:'TopSky High Speed flag ignored as a numeric speed restriction'})
        if(routeGuard.quarantined&&old&&old.state>=1&&old.state<=3&&!issue&&!landed&&!passed&&!resumed&&!requeued)emitted.state=Math.max(old.state,emitted.state)
        // Stale telemetry is excluded from allocation, but remains visible as
        // history. Exclusion must not replace its accepted slot with the original
        // capture, or demote a final aircraft during a source handover.
        if(emitted.lost&&old&&old.state>=1&&old.state<=3&&!landed&&!resumed&&!requeued&&
            old.arrival===p.arrival&&old.departure===p.departure&&old.runway===emitted.runway&&
            (!e.mode||e.mode===old.mode)){
            for(const key of ['sta','staFf','delay','totalDelay','order','state','planningEta','stableTiming','planningEtaCandidate',
                'tmaTiming','tmaAssignment','committedSta','liveBufferedEta','liveBufferedEtaFf','liveEuroscopeEta','liveEuroscopeEtaFf',
                'landingPrediction','landingEtaAvailable','missedRecovery','trafficNeutralEta','trafficNeutralPrediction','trafficNeutralGuard',
                'trafficProfile','routeTimingGuard','routeTimingQuarantined','guidance'] as const)
                (emitted as any)[key]=old[key]
            emitted.eta=old.planningEta??old.stableTiming?.eta??old.eta
            emitted.etaFf=old.etaFf
        }
        // Keep controller edits and normal spacing active, but do not let an
        // airborne pause replace the last credible timing or prove passage.
        if(motion?.held&&old?.euroscopeBaseline&&!landed&&!resumed&&!requeued&&!waitingRecovery&&old.runway===emitted.runway){
            emitted.eta=old.planningEta??old.stableTiming?.eta??previousEtas.get(p.callsign)??old.liveBufferedEta??old.eta;emitted.etaFf=e.etaFfOverride??old.etaFf
            emitted.liveBufferedEta=old.liveBufferedEta??(motion.state?.recovery?previousEtas.get(p.callsign):undefined)??old.eta;emitted.liveBufferedEtaFf=e.etaFfOverride??old.liveBufferedEtaFf??old.etaFf
            emitted.liveEuroscopeEta=old.liveEuroscopeEta;emitted.liveEuroscopeEtaFf=old.liveEuroscopeEtaFf
            emitted.landingPrediction=old.landingPrediction;emitted.passedFeeder=old.passedFeeder
            emitted.ff=old.ff;emitted.feeder=old.feeder;emitted.feederId=old.feederId
            emitted.distanceProfile=old.distanceProfile;emitted.trajectory=old.trajectory;emitted.predictionSource=old.predictionSource
            emitted.feederEtaAvailable=old.feederEtaAvailable;emitted.feederObservationSource=old.feederObservationSource
            emitted.state=old.state;emitted.landingEtaAvailable=old.landingEtaAvailable
            if(motion.state?.recovery&&old.state===0)provisionalTimings.add(p.callsign)
        }
        if(landed)delete feederPassages[p.callsign]
        // Unstable forecasts are provisional, including their last update on
        // entering Stable. Keep capture history intact; schedule from the
        // current landing/feeder pair until a later phase accepts the slot.
        if(bufferMode&&!motion?.held&&!issue&&!old?.issue&&!passed&&!old?.passedFeeder&&!waitingRunwayChange&&!missedRecovery&&
            (state===0||old?.state===0)&&e.target===undefined){
            if(usableArrival&&liveBufferedEta!==undefined&&liveBufferedEtaFf!==undefined){
                emitted.eta=liveBufferedEta+manualFeederShift
                provisionalTimings.add(p.callsign)
            }else if(old){
                emitted.eta=previousEtas.get(p.callsign)??old.eta;emitted.etaFf=old.etaFf
                emitted.sta=old.sta;emitted.staFf=old.staFf
                provisionalTimings.add(p.callsign)
            }
        }
        if(bufferMode){const route=arrivalRoute(p,resetProfileFeeder?undefined:old,passed,confirmedRunwayChange||!!obsoleteApproach);emitted.amanRoute=route.points;emitted.amanRoutePassed=route.index}
        if(runwayTransition?.pending)diagnostics.push(`${p.callsign}: Waiting for EuroScope assignment and active runway plan to agree (${runwayTransition.from} -> ${runwayTransition.to})`)
        const perf=bufferMode?undefined:performanceAt(p.aircraft,p.altitude,'descent',config.performanceModel)
        emitted.aircraftPerformance={type:perf?.type??(aircraftType(p.aircraft)||p.aircraft),status:perf?'matched':PERFORMANCE_SOURCE.ambiguousTypes.includes(aircraftType(p.aircraft))?'ambiguous':'missing',nominalIas:perf?.nominalIas,descentFpm:perf?.descentFpm,blobSha:perf?.blobSha??PERFORMANCE_SOURCE.blobSha,provider:perf?.provider??'generic',profileType:perf?.profileType,match:perf?.match,gainEligible:perf?.gainEligible??false,vmo:perf?.vmo,mmo:perf?.mmo}
        emitted.retiredSwapAt=originalEdits[p.callsign]?.swapAt&&originalEdits[p.callsign]?.target!==undefined&&originalEdits[p.callsign]?.sequenceEditVersion!==2?originalEdits[p.callsign].swapAt:old?.retiredSwapAt
        emitted.editTracking=true;emitted.appliedOrder=e.order;emitted.appliedTarget=e.target;emitted.appliedChangedAt=e.changedAt;emitted.appliedOrderGroup=e.orderGroup
        emitted.gainCapacitySeconds=bufferMode||passed?0:gainCapacitySeconds(p,predictionConfig,prediction.distanceProfile)
        if(fix&&Number.isFinite(p.latitude)&&Number.isFinite(p.longitude)&&(p.positionAgeSeconds??0)<=15)
            emitted.feederDistanceNm=distanceNm(p as GeoPoint,fix)
        emitted.spacingActive=true
        // A skipped fix has no remaining feeder instruction. Remember that
        // separately from passage so a subsequent heading cannot restore it.
        // A usable crossing estimate or explicit override can restore guidance.
        emitted.feederGuidanceBypassed=!!bypassedFeeder&&emitted.ff===feederObservation?.feeder
        const currentFeederGuidance=knownInstructionFeeder(emitted)&&emitted.feederEtaAvailable!==false&&emitted.landingEtaAvailable!==false&&
            !emitted.lost&&!emitted.issue&&emitted.speedDataValid!==false&&!motion?.held&&!routeGuard.quarantined&&Number.isFinite(emitted.etaFf)
        const retainedFeederGuidance=!!old&&old.arrival===emitted.arrival&&old.departure===emitted.departure&&old.ff===emitted.ff&&
            old.mode==='sequenced'&&old.state!==4&&!resumed&&!requeued&&credibleFeederInstruction(old)
        // A missing fix may leave a placeholder ETA-FF at capture time. It is
        // planner data, never proof of a feeder instruction on a later poll.
        emitted.feederGuidanceAvailable=knownInstructionFeeder(emitted)&&(currentFeederGuidance||retainedFeederGuidance)
        emitted.line0Suppressed=landed || !emitted.feederGuidanceAvailable || emitted.feederGuidanceBypassed || !!passed && ((emitted.feederDistanceNm??0)>=12 || (!!old?.line0Suppressed&&old.ff===emitted.ff||!!feederMemory?.line0Suppressed&&feederMemory.ff===emitted.ff)&&!resumed&&!requeued)
        if(manualRecovery){emitted.line0Suppressed=true;emitted.feederGuidanceBypassed=true}
        if(waitingRecovery&&!landed){
            emitted.eta=previousEtas.get(p.callsign)??eta;emitted.sta=old?.sta??eta;emitted.staFf=old?.staFf??etaFf
            emitted.delay=0;emitted.totalDelay=0;emitted.runwayDelay=0;emitted.spacingActive=!!recoveryManualSlot;emitted.line0Suppressed=true
            emitted.tmaAssignment=undefined;emitted.committedSta=undefined
            emitted.refreshedDelayAt=e.refreshDelayAt??old?.refreshedDelayAt??0
        }
        if (issue) diagnostics.push(`${p.callsign}: ${issue}`)
    }
    // Confirmed landings remain as pink history for five minutes, even when
    // EuroScope removes their track. Missing airborne aircraft still disappear.
    for(const old of previous?.flights||[]){
        const edit=edits[old.callsign]||{}
        if(input.terminatedCallsigns?.includes(old.callsign)&&!present.has(old.callsign)&&edit.mode!=='removed'){
            const stamp=old.state===4?old.sta:now
            if(now-stamp<300000)flights.push({...old,state:4,mode:'sequenced',sta:stamp,delay:0,totalDelay:0,lost:false,issue:'',landingDetection:'termination'})
            grounded[old.callsign]=stamp;continue
        }
        if(input.simulation===true&&previous?.simulation===true&&input.source===previous.source&&!present.has(old.callsign)&&
            old.state!==4&&old.mode==='sequenced'&&!old.missedRecovery&&!old.topskyMissedApproach&&(!edit.mode||edit.mode==='sequenced')&&
            !old.lost&&old.altitude>=-100&&old.altitude<200&&old.groundspeed>=40&&old.groundspeed<180&&(old.verticalSpeed??0)<=300){
            const elapsed=now-old.lastSeen+ms(old.positionAgeSeconds??0)
            const surface=surfacePosition(old,{...landingGeometry,...previous.runways},.12)
            if(elapsed>=0&&elapsed<=8000&&surface&&Math.abs(surface.cross)<.08&&headingDifference(old.heading!,surface.heading)<15&&
                surface.along-old.groundspeed*elapsed/3600000<=0){
                flights.push({...old,state:4,sta:now,delay:0,totalDelay:0,runwayDelay:0,planningDelaySeconds:0,lost:false,issue:'',line0Suppressed:true,
                    scheduledBeforeLanding:old.sta,landingRunway:surface.runway,landingDetection:'simulator-removal'})
                grounded[old.callsign]=now
                continue
            }
        }
        if(old.arrival==='ESSA'&&!present.has(old.callsign)&&old.state===4&&now-old.sta<300000&&old.mode==='sequenced'&&
            (!edit.mode||edit.mode==='sequenced')&&(edit.recomputeAt||0)<=old.recomputedAt&&!(edit.requeueAt&&edit.requeueAt>=old.sta))
            {flights.push({...old,lost:false,issue:''});grounded[old.callsign]=old.sta}
    }
    // Restore a briefly missing aircraft among the accepted arrivals by its
    // pre-interruption slot; live ranks may have compacted while it was absent.
    for(const f of flights.filter(f=>reacquired.has(f.callsign)&&!freshEdit(f.callsign)&&f.state>=1)){
        const old=oldByCallsign.get(f.callsign)!,peers=flights.filter(p=>p.callsign!==f.callsign&&p.runway===f.runway&&p.state>=1&&p.state<4&&!p.lost).sort((a,b)=>a.order-b.order)
        const next=peers.findIndex(p=>(oldByCallsign.get(p.callsign)?.sta??p.sta)>old.sta)
        f.order=next===0?peers[0].order-.5:next<0?(peers.at(-1)?.order??old.order)+.5:(peers[next-1].order+peers[next].order)/2
    }
    // Each telemetry packet is the complete current inventory. Aircraft absent
    // from it are removed immediately rather than retained as grey history.
    const entryReservations=new Map<string,EngineFlight[]>()
    // Book deliberate fixed times before inserting automatic traffic around
    // them. A feasible controller target must not lose its feeder slot to a
    // newly recomputed aircraft merely because its runway is processed first.
    for(const f of flights){
        const target=edits[f.callsign]?.target,old=oldByCallsign.get(f.callsign)
        if(target===undefined||edits[f.callsign]?.requeueAt||!feederScheduled(f)||f.lost||f.issue||f.mode!=='sequenced'||f.state===4)continue
        const transfer=old&&!old.passedFeeder?old.sta-old.staFf:f.eta-f.etaFf
        const slots=entryReservations.get(f.ff)??[];slots.push({...f,sta:target,staFf:target-transfer});entryReservations.set(f.ff,slots)
    }
    for (const runway of [...new Set([...currentConfig.active,...(config.pending?.active || []),...flights.filter(f=>f.secondaryRunwayAccepted||f.runwayTransition?.pending).map(f=>`${f.arrival}/${f.runway}`)])]) {
        const queue = flights.filter(f => (f.landingEtaAvailable!==false||f.recoveryManualSlot)&&!f.lost && !f.issue && f.mode === 'sequenced' && f.state !== 4 &&
            (edits[f.callsign]?.runway || `${f.arrival}/${f.runway}`) === runway)
        // A controller edit writes ranks for the whole queue. Only the rows
        // explicitly placed by that edit remain fixed on subsequent updates.
        const fixed = queue.filter(f => (f.state >= 1 || f.runwayTransition || !!f.motionTiming?.held&&oldByCallsign.has(f.callsign) || explicitOrder(edits[f.callsign]) || freshOrder(f.callsign) || oldByCallsign.get(f.callsign)?.mode==='sequenced'&&(oldByCallsign.get(f.callsign)?.state??0)>=1) && f.order !== Number.MAX_SAFE_INTEGER).sort((a, b) => a.order - b.order)
        // Some aircraft confirm before their peers. Preserve the cohort's
        // relative order even if a partial queue has already renumbered them.
        const cohorts=new Map<string,number[]>()
        fixed.forEach((f,i)=>{const t=f.runwayTransition;if(t&&!freshEdit(f.callsign)){const key=`${t.from}:${t.to}`;cohorts.set(key,[...cohorts.get(key)??[],i])}})
        for(const indices of cohorts.values()){
            const members=indices.map(i=>fixed[i]).sort((a,b)=>a.runwayTransition!.order-b.runwayTransition!.order)
            indices.forEach((index,i)=>{fixed[index]=members[i]})
        }
        const moving = sequenceCandidates(queue.filter(f => !fixed.includes(f)))
        const provisionalCohorts=new Map<string,EngineFlight>()
        for (const f of moving) {
            const old=oldByCallsign.get(f.callsign)
            // The provisional ETA may still be based on the original capture.
            // Compare a new flight against accepted Stable slots so a later
            // arrival cannot jump ahead of the established bank.
            let index = fixed.findIndex(p => {
                const acceptedSlot=!old&&p.state>=1?oldByCallsign.get(p.callsign)?.sta:undefined
                return (edits[p.callsign]?.target??acceptedSlot??p.eta)>f.eta
            })
            if (index < 0) index = fixed.length
            if(f.distanceProfile&&!f.passedFeeder){
                const preceding=fixed.reduce((boundary,p,i)=>p.ff===f.ff&&!p.passedFeeder&&edits[p.callsign]?.requeueAt===undefined&&p.etaFf<=f.etaFf?i+1:boundary,0)
                index=Math.max(index,preceding)
            }
            const explicit=old?.mode==='sequenced' && (edits[f.callsign]?.recomputeAt||0)>(old?.recomputedAt||0)
            const missed=old?.mode==='missed'
            if(old?.state===0 && !explicit && old.mode==='sequenced'){
                // A known unstable prediction may move among unstable peers,
                // but cannot reshuffle an already committed Stable sequence.
                const preceding=fixed.reduce((boundary,p,i)=>p.state>=1&&(oldByCallsign.get(p.callsign)?.order??Infinity)<old.order?i+1:boundary,0)
                const following=fixed.findIndex(p=>p.state>=1&&(oldByCallsign.get(p.callsign)?.order??-1)>old.order)
                index=Math.max(preceding,Math.min(index,following<0?fixed.length:following))
                // Several provisional arrivals can share this same accepted
                // boundary. Insert them in their already sorted cohort order;
                // repeatedly inserting at the boundary would reverse the bank.
                const cohort=`${preceding?fixed[preceding-1].callsign:''}:${following<0?'':fixed[following].callsign}`
                const prior=provisionalCohorts.get(cohort)
                if(prior)index=Math.max(index,fixed.indexOf(prior)+1)
                provisionalCohorts.set(cohort,f)
            }
            const protectedEnd = fixed.reduce((last, p, i) => p.state >= (missed?3:2) ? i + 1 : last, 0)
            if ((!old||old.state===0||old.mode!=='sequenced')&&!explicit) index = Math.max(index, protectedEnd)
            fixed.splice(index, 0, f)
        }
        for(const f of fixed){
            const old=oldByCallsign.get(f.callsign)
            const reset=provisionalTimings.has(f.callsign)||!old||!!f.euroscopeBaseline&&f.euroscopeBaseline.at!==old.euroscopeBaseline?.at||old.runway!==f.runway||old.mode!=='sequenced'||!f.runwayTransition?.pending&&(edits[f.callsign]?.recomputeAt||0)>old.recomputedAt||!!f.trajectory&&old.trajectory?.model!==f.trajectory.model
            const timing=old?.stableTiming
            // Capture history stays immutable. A feasible earlier pair accepted
            // during Stable becomes the planning reference for later phases and
            // rate/closure recalculation, rather than reviving the first ETA.
            if(!reset&&config.timingModel==='euroscope-buffer'&&input.source!=='DEMO'&&timing&&
                old.departure===f.departure&&old.arrival===f.arrival&&old.runway===f.runway&&old.ff===f.ff&&
                timing.runway===`${f.arrival}/${f.runway}`&&timing.ff===f.ff&&timing.baselineAt===f.euroscopeBaseline?.at&&
                f.mode==='sequenced'&&old.mode==='sequenced'&&old.state>=1&&f.state>=1&&
                Number.isFinite(timing.at)&&timing.at<=now&&Number.isFinite(timing.eta)&&Number.isFinite(timing.etaFf)&&timing.eta>=timing.etaFf){
                f.stableTiming={...timing};f.eta=timing.eta
            }
            // The original capture is history, not a new forecast observation.
            // A model handover may already have accepted a better planning
            // reference without rewriting that capture. Never restart its
            // confirmation timer merely by loading the same old baseline.
            const retainedCapture=!reset&&config.timingModel==='euroscope-buffer'&&input.source!=='DEMO'&&
                f.euroscopeBaseline?.at===old.euroscopeBaseline?.at&&f.eta===f.euroscopeBaseline?.eta
            if(retainedCapture)f.eta=old.planningEta??f.stableTiming?.eta??f.eta
            f.planningEta=reset?f.eta:f.stableTiming?.eta??old.planningEta??old.eta
            if(f.motionTiming?.held){
                // A pause holds the accepted planning reference as well as the
                // displayed forecast. Do not finish a pre-pause candidate timer
                // against the obsolete original capture.
                f.planningEta=old?.planningEta??f.eta;f.planningEtaCandidate=undefined
            }else if(!reset&&Math.abs(f.eta-f.planningEta)>30000){
                const candidate=old.planningEtaCandidate
                const sameTrend=candidate&&Math.sign(candidate.eta-f.planningEta)===Math.sign(f.eta-f.planningEta)&&Math.abs(candidate.eta-f.eta)<=30000
                // Compare successive estimates, not every update with the
                // first sample. A steady correction must not restart its
                // timer forever merely because it totals more than 30 sec.
                f.planningEtaCandidate={eta:f.eta,since:sameTrend?candidate.since:now}
                if(now-f.planningEtaCandidate.since>=15000){f.planningEta=f.eta;f.planningEtaCandidate=undefined}
            }else f.planningEtaCandidate=undefined
        }
        const freshOrderEdit=fixed.some(f=>{
            const edit=edits[f.callsign],old=oldByCallsign.get(f.callsign)
            // Recompute carries a Frozen aircraft's existing rank through the
            // command. Writing that same rank is not a new controller reorder
            // and must not suppress allocation of the other selected flights.
            const retainedFrozenRank=old?.state===3&&edit?.order===old.order&&edit?.target===undefined&&
                (edit?.recomputeAt??0)>old.recomputedAt&&edit?.sequenceAt!==edit?.recomputeAt
            return !retainedFrozenRank&&explicitOrder(edit)&&(freshOrder(f.callsign)||freshEdit(f.callsign)&&edit?.target!==undefined&&!edit?.swapAt&&edit?.target!==old?.appliedTarget)
        })
        const recomputing=new Set(fixed.filter(f=>{
            const old=oldByCallsign.get(f.callsign)
            return shortcutRefreshes.has(f.callsign)||old?.mode==='sequenced'&&!f.runwayTransition?.pending&&(edits[f.callsign]?.recomputeAt??0)>old.recomputedAt
        }).map(f=>f.callsign))
        const refreshedGroup=config.timingModel==='euroscope-buffer'&&fixed.filter(f=>recomputing.has(f.callsign)&&f.state<3).length>1
        // A partial Recompute releases only the selected allocations. Keep
        // the other established arrivals together as scheduled anchors before
        // inserting the refreshed group. Mixing their forecast ranks with
        // their retained, later STAs can otherwise rotate whole cohorts and
        // turn previous automatic spacing into another independent delay.
        const committed=fixed.filter(f=>oldByCallsign.get(f.callsign)?.landingEtaAvailable!==false&&oldByCallsign.get(f.callsign)?.mode==='sequenced'&&
            (f.state>=2&&(oldByCallsign.get(f.callsign)?.state??0)>=2&&!(refreshedGroup&&recomputing.has(f.callsign)&&f.state<3)||
                recomputing.size&&!recomputing.has(f.callsign)&&f.state>=1&&(oldByCallsign.get(f.callsign)?.state??0)>=1))
        const accepted=(f:EngineFlight)=>edits[f.callsign]?.target??(recomputing.has(f.callsign)&&(oldByCallsign.get(f.callsign)?.state??3)<3?f.planningEta:undefined)??(f.passedFeeder&&oldByCallsign.get(f.callsign)?.mode==='sequenced'&&(edits[f.callsign]?.recomputeAt??0)<=oldByCallsign.get(f.callsign)!.recomputedAt?oldByCallsign.get(f.callsign)?.tmaAssignment?.sta??oldByCallsign.get(f.callsign)?.sta:undefined)??(f.state<3?f.planningEta:undefined)??oldByCallsign.get(f.callsign)?.committedSta??oldByCallsign.get(f.callsign)?.tmaTiming?.referenceSta??
            (oldByCallsign.get(f.callsign)?oldByCallsign.get(f.callsign)!.sta-(oldByCallsign.get(f.callsign)!.closureDelayMs||0)-(oldByCallsign.get(f.callsign)!.rateDelayMs||0)-(oldByCallsign.get(f.callsign)!.wakeDelayMs||0):f.eta)
        if(refreshedGroup&&!committed.length&&!freshOrderEdit)fixed.splice(0,fixed.length,...sequenceCandidates(fixed))
        if(committed.length&&!freshOrderEdit){
            const positions=new Map(fixed.map((f,i)=>[f.callsign,i]))
            const pending=fixed.filter(f=>!committed.includes(f))
            const provisional=recomputing.size?sequenceCandidates(pending):pending
            const legacyOrder=committed.some(f=>!oldByCallsign.get(f.callsign)?.editTracking)
            const merged=[...committed].sort((a,b)=>recomputing.size?
                oldByCallsign.get(a.callsign)!.order-oldByCallsign.get(b.callsign)!.order:
                legacyOrder?accepted(a)-accepted(b)||a.order-b.order:a.order-b.order)
            const scheduled=new Map<string,number>()
            const rescheduleMerged=()=>{
                // Project the same feeder reservations and rate windows used
                // by allocation. A few seconds of feeder spacing can open a
                // landing slot; the next command must not discover it first.
                const reservations=new Map([...entryReservations].map(([ff,slots])=>[ff,[...slots]]))
                let prior:EngineFlight|undefined
                for(const f of merged){
                    const old=oldByCallsign.get(f.callsign),e=edits[f.callsign]??{}
                    const anchor=e.target??(recomputing.has(f.callsign)&&f.state<3||!old?f.planningEta!:old.tmaAssignment?.sta??old.sta)
                    const rate=windConfig(effectiveConfig(config,anchor),f.arrival,winds,now)
                    const gap=ms(Math.max(rate.rates[runway],prior?wakeInterval(prior.wake,f.wake,runway,rate):0))+ms(((prior?.slotAfter??0)+f.slotBefore)*60)
                    const observation=f.liveBufferedEta??f.eta,precedingBank=prior?.feederDelivery
                    const blockingSlot=config.slots.find(s=>s.runway===runway&&s.end>now&&observation>=s.begin&&observation<s.end)??
                        (precedingBank&&prior&&observation<prior.sta+gap+60000?config.slots.find(s=>s.id===precedingBank.gapId&&s.runway===runway&&s.end>now):undefined)
                    const delivery=config.timingModel==='euroscope-buffer'&&blockingSlot&&e.target===undefined&&!e.closurePosition&&!f.runwayTransition?.pending?feederDelivery(f,rate):undefined
                    const transfer=Math.max(0,delivery?ms(delivery.seconds):f.motionTiming?.held&&old?old.sta-old.staFf:provisionalTimings.has(f.callsign)?f.eta-f.etaFf:old&&!recomputing.has(f.callsign)&&!f.passedFeeder?old.sta-old.staFf:f.stableTiming?f.stableTiming.eta-f.stableTiming.etaFf:f.euroscopeBaseline?f.euroscopeBaseline.eta-f.euroscopeBaseline.etaFf:f.eta-f.etaFf)
                    const slot=currentStableSlot(f,prior,config,winds,now,reservations.get(f.ff)??[],{anchor:delivery?f.etaFf+transfer:anchor,transfer})
                    const time=slot?.time??afterSlots(Math.max(anchor,f.minimumArrival,prior?prior.sta+gap:-Infinity),runway,config)
                    scheduled.set(f.callsign,time)
                    prior={...f,sta:time,staFf:time-transfer,feederDelivery:delivery?{...delivery,gapId:blockingSlot!.id}:undefined}
                    if(feederScheduled(f)){
                        const slots=(reservations.get(f.ff)??[]).filter(p=>p.callsign!==f.callsign)
                        slots.push(prior);reservations.set(f.ff,slots)
                    }
                }
            }
            if(recomputing.size)rescheduleMerged()
            const insertionTime=(f:EngineFlight)=>scheduled.get(f.callsign)??accepted(f)
            let preceding:EngineFlight|undefined,precedingTime=-Infinity
            for(const f of provisional){
                const old=oldByCallsign.get(f.callsign)
                // On ordinary telemetry, fixed already bounds known Unstable
                // traffic between accepted neighbours and retains Stable order.
                // Promotion must keep that position too: comparing its forecast
                // with peers' held STAs can move it forward while keeping its
                // old later slot, charging the intervening spacing again.
                const retainPosition=!recomputing.size&&old?.mode==='sequenced'&&old.editTracking
                if(retainPosition||old?.mode==='sequenced'&&old.state>=1&&f.state>=1&&!recomputing.has(f.callsign)){
                    // A nonselected accepted arrival also keeps its place
                    // during a partial Recompute, including on promotion.
                    const index=merged.findIndex(p=>retainPosition?positions.get(p.callsign)!>positions.get(f.callsign)!:p.order>f.order)
                    merged.splice(index<0?merged.length:index,0,f)
                    preceding=f;precedingTime=Math.max(f.planningEta!,f.minimumArrival)
                    continue
                }
                const candidate=edits[f.callsign]?.target??Math.max(f.planningEta!,f.minimumArrival)
                const rate=windConfig(effectiveConfig(config,candidate),f.arrival,winds,now)
                const newcomerFloor=!old&&!(config.timingModel==='euroscope-buffer'&&(f.passedFeeder||f.tmaEntryAccepted))?Math.max(...committed.filter(p=>p.state>=2).map(p=>insertionTime(p)+ms(Math.max(rate.rates[runway],wakeInterval(p.wake,f.wake,runway,rate))))):-Infinity
                const earliest=Math.max(candidate,newcomerFloor,preceding?precedingTime+ms(Math.max(rate.rates[runway],wakeInterval(preceding.wake,f.wake,runway,rate))):-Infinity)
                let start=earliest,index=merged.length
                for(let j=0;j<merged.length;j++){
                    const prior=merged[j-1],next=merged[j]
                    const priorTime=prior===preceding?precedingTime:prior?insertionTime(prior):-Infinity
                    start=Math.max(earliest,prior?priorTime+ms(Math.max(rate.rates[runway],wakeInterval(prior.wake,f.wake,runway,rate)))+ms((prior.slotAfter+f.slotBefore)*60):-Infinity)
                    start=afterSlots(start,runway,config)
                    const reinserting=oldByCallsign.get(f.callsign)?.mode==='missed'&&!!edits[f.callsign]?.recoveryEntry
                    const flexible=config.timingModel==='euroscope-buffer'&&(reinserting&&next.state<3||(f.state>=2||f.missedRecovery)&&!next.passedFeeder&&next.state<2)&&edits[next.callsign]?.target===undefined&&!explicitOrder(edits[next.callsign])&&!next.slotBefore&&!next.slotAfter&&!next.closurePosition
                    if(start+ms(Math.max(rate.rates[runway],wakeInterval(f.wake,next.wake,runway,rate)))+ms((f.slotAfter+next.slotBefore)*60)<=insertionTime(next)||flexible&&start<=insertionTime(next)){index=j;break;}
                }
                if(index===merged.length&&merged.length){const prior=merged.at(-1)!;start=afterSlots(Math.max(earliest,insertionTime(prior)+ms(Math.max(rate.rates[runway],wakeInterval(prior.wake,f.wake,runway,rate)))+ms((prior.slotAfter+f.slotBefore)*60)),runway,config)}
                if(recomputing.size)scheduled.set(f.callsign,start)
                merged.splice(index,0,f)
                // Inserting one refreshed arrival can move the following
                // accepted anchors through real spacing. Propagate that once
                // here so the next refreshed arrival sees the same free space
                // as another identical Recompute would otherwise discover.
                if(recomputing.size)rescheduleMerged()
                preceding=f;precedingTime=scheduled.get(f.callsign)??start
            }
            fixed.splice(0,fixed.length,...merged)
        }
        // Reconcile sustained forecast inversions while retaining explicit
        // slots and gaps. Stable repairs are local to one feeder and require
        // both fresh feeder and landing forecasts to agree on the order.
        const promotingCorrection=(f:EngineFlight)=>f.state===2&&oldByCallsign.get(f.callsign)?.state===1&&
            !!oldByCallsign.get(f.callsign)?.sequenceCorrectionCandidate&&!f.topskyHoldingPoint&&f.feederObservationSource!=='holding'
        const automatic=(f:EngineFlight)=>(f.state<=1||promotingCorrection(f))&&!f.motionTiming?.held&&(!!f.trajectory||!!f.landingPrediction&&f.landingEtaAvailable!==false)&&!f.routeTimingQuarantined&&!f.lost&&!f.issue&&!f.passedFeeder&&!oldByCallsign.get(f.callsign)?.passedFeeder&&edits[f.callsign]?.target===undefined&&!explicitOrder(edits[f.callsign])&&
            !f.slotBefore&&!f.slotAfter&&!f.closurePosition&&!f.missedRecovery&&!f.topskyHoldingPoint&&f.feederObservationSource!=='holding'&&
            !f.runwayTransition?.pending&&f.feederEtaAvailable!==false&&edits[f.callsign]?.etaFfOverride===undefined
        const stableOrderEvidence=(f:EngineFlight)=>config.timingModel==='euroscope-buffer'&&input.source!=='DEMO'&&
            f.feederGuidanceAvailable===true&&f.speedDataValid!==false&&!f.initialProfile?.pending&&
            (f.positionAgeSeconds??0)<=15&&f.motionTiming?.movingSince!==undefined&&!f.motionTiming.recovery&&
            f.liveBufferedEta!==undefined&&Number.isFinite(f.etaFf)&&f.liveBufferedEta>=f.etaFf&&
            (f.landingPrediction?.method==='aircraft-profile'&&f.landingPrediction.routeTiming?.feeder?.name===f.ff||
                f.landingPrediction?.rawClockRejected===true&&f.feederObservationSource==='track')
        const stablePairFits=(first:EngineFlight,second:EngineFlight,before:EngineFlight|undefined,after:EngineFlight|undefined)=>{
            const reservations=entryReservations.get(first.ff)??[]
            const previousSlot=before&&(oldByCallsign.get(before.callsign)??before)
            const firstSlot=currentStableSlot(first,previousSlot,config,winds,now,reservations)
            if(!firstSlot||firstSlot.time-first.liveBufferedEta!>60000)return false
            const firstReservation={...first,sta:firstSlot.time,staFf:firstSlot.time-(first.liveBufferedEta!-first.etaFf)}
            const secondSlot=currentStableSlot(second,firstReservation,config,winds,now,[...reservations,firstReservation])
            if(!secondSlot||secondSlot.time-second.liveBufferedEta!>60000)return false
            if(!after)return true
            // A repair must fit ahead of the next accepted slot. Moving one
            // pair must not create fresh delivery work for the rest of the bank.
            const next=oldByCallsign.get(after.callsign)??after
            const plan=windConfig(effectiveConfig(config,next.sta),after.arrival,winds,now)
            const runwayGap=ms(Math.max(plan.rates[runway],wakeInterval(second.wake,after.wake,runway,plan)))+
                ms((second.slotAfter+after.slotBefore)*60)
            if(secondSlot.time+runwayGap>next.sta+1)return false
            return after.ff!==second.ff||after.passedFeeder||
                secondSlot.time-(second.liveBufferedEta!-second.etaFf)+ms(plan.rates[runway])<=next.staFf+1
        }
        const corrected=new Set<string>()
        for(const f of fixed){
            const candidate=oldByCallsign.get(f.callsign)?.sequenceCorrectionCandidate
            if(!promotingCorrection(f)||!automatic(f)||!candidate||now-candidate.since<15000)continue
            const leader=fixed.find(p=>p.callsign===candidate.leader)
            // The accepted-arrival merge may already have moved the newly
            // promoted flight ahead. Its old spacing work must be released in
            // that same update, even when there is no pair left to swap below.
            if(leader&&automatic(leader)&&leader.state===0&&fixed.indexOf(f)<fixed.indexOf(leader)&&
                (f.ff===leader.ff?leader.etaFf-f.etaFf>60000:leader.planningEta!-f.planningEta!>60000))corrected.add(f.callsign)
        }
        // Route/motion guards already accepted these later forecasts. Publish
        // their loss of an Unstable slot in the same calculation, rather than
        // charging followers for a provisional position during another timer.
        const laterProvisional=new Set(fixed.filter(f=>{
            const old=oldByCallsign.get(f.callsign)
            return automatic(f)&&f.state===0&&old?.state===0&&!f.motionTiming?.held&&provisionalTimings.has(f.callsign)&&
                f.planningEta!-(old.planningEta??previousEtas.get(f.callsign)??old.eta)>60000
        }).map(f=>f.callsign))
        for(let i=1;i<fixed.length;i++){
            const follower=fixed[i]
            if(!automatic(follower))continue
            let destination=i,allFinal=true,crossesStable=false
            for(let j=i-1;j>=0;j--){
                const leader=fixed[j]
                const upstream=follower.ff===leader.ff&&(!follower.passedFeeder||!leader.passedFeeder)
                const observedFinal=follower.finalAlongNm!==undefined&&leader.finalAlongNm!==undefined&&follower.finalAlongNm<leader.finalAlongNm
                const stableLeader=leader.state===1&&!promotingCorrection(follower)
                const landingLead=stableLeader?leader.liveBufferedEta!:leader.planningEta!
                const landingFollow=stableLeader?follower.liveBufferedEta!:follower.planningEta!
                const inversion=upstream ? leader.etaFf-follower.etaFf>60000 :
                    landingLead-landingFollow>(observedFinal?30000:60000)
                if(!automatic(leader)||leader.state>=2||!inversion)break
                // Finish any provisional correction before extending it
                // into Stable history. Promotion must still release work
                // caused by the provisional neighbour in the current tick.
                if(leader.state===1&&(!stableLeader||j!==i-1||!upstream||
                    recomputing.size||freshOrderEdit||!stableOrderEvidence(leader)||!stableOrderEvidence(follower)||
                    landingLead-landingFollow<=60000))break
                crossesStable ||= stableLeader
                destination=j;allFinal=allFinal&&observedFinal
                if(crossesStable)break
            }
            if(destination===i)continue
            const leader=fixed[destination]
            const candidate=oldByCallsign.get(follower.callsign)?.sequenceCorrectionCandidate
            follower.sequenceCorrectionCandidate=candidate?.leader===leader.callsign?candidate:{leader:leader.callsign,since:now}
            const forecastReconciled=!crossesStable&&fixed.slice(destination,i).some(f=>laterProvisional.has(f.callsign))
            // Accept a sustained pending correction before promotion protects
            // its old erroneous slot. Existing Superstable history stays fixed.
            const confirmation=!crossesStable&&(allFinal||promotingCorrection(follower))?15000:45000
            if(!forecastReconciled&&now-follower.sequenceCorrectionCandidate.since<confirmation)continue
            if(crossesStable&&!stablePairFits(follower,leader,fixed[destination-1],fixed[i+1]))continue
            // Reinsert once across the confirmed automatic block instead of
            // imposing another full timer for every individual queue place.
            for(const crossed of fixed.slice(destination,i+1)){
                corrected.add(crossed.callsign)
                if(crossesStable&&crossed.state===1&&crossed.euroscopeBaseline&&stableOrderEvidence(crossed)){
                    const eta=crossed.liveBufferedEta!
                    crossed.eta=eta;crossed.planningEta=eta;crossed.planningEtaCandidate=undefined
                    crossed.stableTiming={at:now,baselineAt:crossed.euroscopeBaseline.at,runway,ff:crossed.ff,eta,etaFf:crossed.etaFf}
                }
            }
            fixed.splice(i,1);fixed.splice(destination,0,follower)
            follower.sequenceCorrectionCandidate=undefined
        }
        fixed.splice(0,fixed.length,...preserveEnteredOrder(fixed,oldByCallsign,edits,freshEdit))
        // Unentered forecasts can lose a provisional slot; they must not
        // push an accepted TMA time back when their own ETA gets later.
        let projected:{flight:EngineFlight;time:number}|undefined
        const projectedFeeders=new Map<string,number>()
        for(let i=0;i<fixed.length;i++){
            const f=fixed[i],e=edits[f.callsign]??{}
            const rate=windConfig(effectiveConfig(config,f.eta),f.arrival,winds,now)
            const gap=ms(Math.max(rate.rates[runway],projected?wakeInterval(projected.flight.wake,f.wake,runway,rate):0))+ms(((projected?.flight.slotAfter??0)+f.slotBefore)*60)
            const observation=f.liveBufferedEta??f.eta
            const precedingBank=projected?.flight.feederDelivery
            const blockingSlot=config.slots.find(s=>s.runway===runway&&s.end>now&&observation>=s.begin&&observation<s.end)??
                (precedingBank&&projected&&observation<projected.time+gap+60000?config.slots.find(s=>s.id===precedingBank.gapId&&s.runway===runway&&s.end>now):undefined)
            const delivery=config.timingModel==='euroscope-buffer'&&blockingSlot&&e.target===undefined&&!e.closurePosition&&!f.runwayTransition?.pending?feederDelivery(f,rate):undefined
            f.feederDelivery=delivery?{...delivery,gapId:blockingSlot!.id}:undefined
            const transfer=Math.max(0,delivery?ms(delivery.seconds):provisionalTimings.has(f.callsign)?f.eta-f.etaFf:f.stableTiming?f.stableTiming.eta-f.stableTiming.etaFf:f.euroscopeBaseline?f.euroscopeBaseline.eta-f.euroscopeBaseline.etaFf:f.eta-f.etaFf),feederLeader=f.distanceProfile&&!f.passedFeeder?projectedFeeders.get(f.ff):undefined
            const feederFloor=feederLeader===undefined?-Infinity:feederLeader+ms(rate.rates[runway])+ms((f.slotBefore+(projected?.flight.slotAfter??0))*60)+transfer
            const projectedStart=afterSlots(Math.max(e.target??(delivery?f.etaFf+transfer:Math.max(f.planningEta??f.eta,f.eta)),f.passedFeeder?-Infinity:f.minimumArrival,projected?projected.time+gap:-Infinity,feederFloor),runway,config)
            const start=feederScheduled(f)?entrySlot(projectedStart,transfer,f,entryReservations.get(f.ff)??[],config,ms(rate.rates[runway])).time:projectedStart
            if(!f.feederDelivery&&!f.passedFeeder&&e.order===undefined&&e.target===undefined&&!f.slotBefore&&!f.slotAfter&&!e.closurePosition&&!f.missedRecovery){
                const nextIndex=fixed.findIndex((p,j)=>j>i&&(p.passedFeeder||edits[p.callsign]?.target!==undefined&&!edits[p.callsign]?.requeueAt)&&oldByCallsign.get(p.callsign)?.mode==='sequenced'&&(oldByCallsign.get(p.callsign)?.state??0)>=1)
                if(nextIndex>=0){
                    const next=fixed[nextIndex],followingGap=ms(Math.max(rate.rates[runway],wakeInterval(f.wake,next.wake,runway,rate)))+ms((f.slotAfter+next.slotBefore)*60)
                    if(start+followingGap>afterSlots(accepted(next),runway,config)){
                        fixed.splice(i,1);fixed.splice(nextIndex,0,f);i--;continue
                    }
                }
            }
            projected={flight:f,time:f.passedFeeder?Math.max(accepted(f),projected?projected.time+gap:-Infinity):start}
            if(f.distanceProfile&&!f.passedFeeder)projectedFeeders.set(f.ff,projected.time-transfer)
        }
        let last: EngineFlight | undefined
        const feederLeaders=new Map<string,EngineFlight>()
        for (let i = 0; i < fixed.length; i++) {
            const f = fixed[i]
            const old = oldByCallsign.get(f.callsign)
            const releaseDelay=!!old&&f.state<3&&old.delay>0&&edits[f.callsign]?.target===undefined&&
                (edits[f.callsign]?.releaseDelayAt??0)>(old.releasedDelayAt??0)
            f.releasedDelayAt=edits[f.callsign]?.releaseDelayAt??old?.releasedDelayAt
            const recomputed=!!old && !f.runwayTransition?.pending && ((edits[f.callsign]?.recomputeAt || 0)>old.recomputedAt||!!f.euroscopeBaseline&&f.euroscopeBaseline.at!==old.euroscopeBaseline?.at)
            let arrivalConfig = windConfig(effectiveConfig(config, Math.max(edits[f.callsign]?.target ?? old?.sta ?? f.eta,f.minimumArrival)),f.arrival,winds,now)
            let planKey=JSON.stringify([runway,arrivalConfig.rates[runway],config.slots,f.slotBefore,f.slotAfter])
            const planChanged=!!old && old.planKey!==planKey
            const preserveTarget = !recomputed && f.state >= 1 && old && old.state>=1 && old.sta > now &&
                (edits[f.callsign]?.recomputeAt || 0) <= old.recomputedAt && old.order === f.order && !planChanged
            const reference = edits[f.callsign]?.target ?? (preserveTarget ? Math.min(f.eta, old.sta) : f.eta)
            const closurePosition=edits[f.callsign]?.closurePosition
            const selectedClosure=config.slots.find(s=>s.id===closurePosition?.id&&s.runway===runway)
            const closureMoved=!!old&&JSON.stringify(edits[f.callsign]?.closurePosition)!==JSON.stringify(old.closurePosition)
            const explicitlyReordered=!!old && freshEdit(f.callsign) && ((edits[f.callsign]?.order!==undefined&&edits[f.callsign]?.order!==old.order)||(closureMoved&&(edits[f.callsign]?.changedAt||0)>previous!.timestamp-1))
            const finalReordered=!!old && f.state===3 && old.order!==i && f.finalAlongNm!==undefined
            const predecessorChanged=!!old && previous?.flights.find(p=>p.mode==='sequenced'&&p.order===old.order-1&&(edits[p.callsign]?.runway||`${p.arrival}/${p.runway}`)===runway)?.callsign!==last?.callsign
            const oldPlan=old?.planKey?JSON.parse(old.planKey):undefined
            const nonClosurePlanChanged=!!oldPlan && (oldPlan[0]!==runway || oldPlan[1]!==arrivalConfig.rates[runway] || oldPlan[3]!==f.slotBefore || oldPlan[4]!==f.slotAfter)
            const protectedBase=old && old.state>=1 && f.state>=1 && !recomputed && (!nonClosurePlanChanged || f.passedFeeder)
            const tmaProtected=(f.passedFeeder||f.state>=2) && !!old && old.state>=1 && !recomputed && old.mode==='sequenced'
            const currentAutomaticRate=!!f.trajectory&&edits[f.callsign]?.target===undefined&&!f.missedRecovery
            let acceptedRate=f.passedFeeder && tmaProtected && !explicitlyReordered&&!currentAutomaticRate ? old.tmaTiming?.rateSeconds??oldPlan?.[1]??arrivalConfig.rates[runway] : arrivalConfig.rates[runway]
            let gap=ms(Math.max(acceptedRate,last?wakeInterval(last.wake,f.wake,runway,arrivalConfig):0))+ms(((last?.slotAfter||0)+f.slotBefore)*60)
            // Recover spacing by advancing only the first, unprotected arrival.
            // It must have a model-supported margin and no closure to cross.
            if(i===1&&last&&last.spacingActive&&last.state<=1&&!last.passedFeeder&&!last.missedRecovery&&
                edits[last.callsign]?.target===undefined&&!last.slotBefore&&!last.slotAfter&&!last.closureDelayMs&&last.delay===0&&
                !config.slots.some(s=>s.runway===runway&&s.end>now&&s.begin<last!.sta)){
                const needed=Math.max(0,last.sta+gap-f.eta)
                const capacity=Math.min(ms(last.gainCapacitySeconds??0),last.sta-Math.max(now,last.minimumArrival))
                const advance=Math.floor(Math.min(needed,capacity)/1000)*1000
                if(advance>=30000){
                    last.sta-=advance;last.staFf-=advance;last.automaticGainSeconds=advance/1000
                    last.delay=Math.round((last.sta-last.eta)/1000);last.runwayDelay=last.delay;last.planningDelaySeconds=last.delay;last.totalDelay=Math.round((last.staFf-last.etaFf)/1000)
                    if(last.distanceProfile&&!last.passedFeeder)feederLeaders.set(last.ff,last)
                }
            }
            const beforeClosure=old ? (old.automaticGainSeconds&&f.state<=1&&!f.passedFeeder?f.eta:old.sta)-(old.closureDelayMs||0)-(tmaProtected ? (old.wakeDelayMs||0)+(old.rateDelayMs||0) : 0) : f.eta
            const oldLeader=previous?.flights.find(p=>p.mode==='sequenced'&&p.order===(old?.order??0)-1&&`${p.arrival}/${p.runway}`===runway)
            const leaderReplanned=!!last&&oldLeader?.callsign===last.callsign&&last.tmaAssignment?.at===now&&Math.abs(last.sta-oldLeader.sta)>1000
            const inconsistentHistory=!!old?.guidance&&Math.abs(old.guidance.scheduled-(old.passedFeeder?old.sta:old.staFf))>1000
            const targetRemoved=retiredTargets.has(f.callsign)||old?.appliedTarget!==undefined&&edits[f.callsign]?.target===undefined
            const releaseUpstream=!f.feederGuidanceBypassed&&!f.routeTimingQuarantined&&!f.motionTiming?.held&&!f.topskyHoldingPoint&&f.feederObservationSource!=='holding'&&!recomputing.size&&!freshOrderEdit&&f.state<=1&&!f.passedFeeder&&!!old&&old.delay>0&&old.mode==='sequenced'&&
                edits[f.callsign]?.target===undefined&&edits[f.callsign]?.etaFfOverride===undefined&&!explicitOrder(edits[f.callsign])&&
                !selectedClosure&&!f.slotBefore&&!f.slotAfter&&!f.missedRecovery&&(f.liveBufferedEta??f.eta)<old.sta-1000
            // An automatic Stable arrival has no delivery work to retain
            // when its current landing/feeder pair fits behind its actual leader.
            // Keep capture history, controller slots, holds and later phases;
            // only release the otherwise fictitious upstream instruction.
            const liveTransfer=f.liveBufferedEta===undefined?undefined:f.liveBufferedEta-f.etaFf
            const fallbackBufferChanged=f.landingPrediction?.method==='fallback'&&old?.euroscopeBaseline?.landingMethod==='fallback'&&
                Math.abs(f.landingPrediction.correctionSeconds-old.euroscopeBaseline.bufferMinutes*60)>1
            const lowTrafficRefresh=automaticTraffic&&(trafficModes?.[runway]?.mode==='low'||!!old?.trafficProfile&&!!f.trafficProfile&&old.trafficProfile.mode!==f.trafficProfile.mode)&&!!f.trafficProfile&&old?.state===1&&f.state===1&&(old.delay??0)<=0&&!old.feederDelayMs&&!old.closureDelayMs&&!old.wakeDelayMs&&!old.rateDelayMs
            const stableForecastCandidate=config.timingModel==='euroscope-buffer'&&input.source!=='DEMO'&&!f.routeTimingQuarantined&&f.state===1&&old?.state===1&&old.mode==='sequenced'&&old.runway===f.runway&&old.ff===f.ff&&
                !f.passedFeeder&&!old.passedFeeder&&!f.lost&&!f.issue&&f.landingEtaAvailable!==false&&f.feederEtaAvailable!==false&&f.speedDataValid!==false&&
                !f.motionTiming?.held&&f.feederObservationSource!=='holding'&&!f.topskyHoldingPoint&&!f.missedRecovery&&!old.missedRecovery&&!f.runwayTransition?.pending&&!f.feederDelivery&&
                !((f.assignedHeading??0)>0&&f.feederObservationSource!=='track')&&(!f.direct||f.direct===f.ff||f.route.findIndex(p=>p.name===f.direct)>=0&&f.route.findIndex(p=>p.name===f.direct)<=f.route.findIndex(p=>p.name===f.ff))&&
                !f.initialProfile?.pending&&f.initialProfile?.appliedAt!==now&&!fallbackBufferChanged&&!manualCalls.has(f.callsign)&&!recomputing.size&&!freshOrderEdit&&!recomputed&&!explicitlyReordered&&
                edits[f.callsign]?.target===undefined&&edits[f.callsign]?.etaFfOverride===undefined&&!explicitOrder(edits[f.callsign])&&!selectedClosure&&!closurePosition&&!f.slotBefore&&!f.slotAfter&&
                f.liveBufferedEta!==undefined&&Number.isFinite(liveTransfer)&&liveTransfer!>=0
            const earlierPair=stableForecastCandidate&&f.liveBufferedEta!<=old.sta+1&&
                (f.liveBufferedEta!<old.sta-1000||f.etaFf<old.staFf-1000)
            const laterPair=stableForecastCandidate&&!lowTrafficRefresh&&f.liveBufferedEta!>old.sta+60000
            if(laterPair&&stableOrderEvidence(f)){
                const prior=old.stableForecastCandidate
                const consistent=prior&&Math.abs(prior.eta-f.liveBufferedEta!)<=30000&&Math.abs(prior.etaFf-f.etaFf)<=30000
                f.stableForecastCandidate={eta:f.liveBufferedEta!,etaFf:f.etaFf,since:consistent?prior.since:now}
            }
            const confirmedLater=!!f.stableForecastCandidate&&now-f.stableForecastCandidate.since>=45000
            const stableSlot=stableForecastCandidate&&(lowTrafficRefresh||earlierPair||confirmedLater)?
                currentStableSlot(f,last,config,winds,now,entryReservations.get(f.ff)??[]):undefined
            // A later automatic forecast may give up its old slot, but must
            // not advance into a following controller commitment.
            const following=confirmedLater?fixed[i+1]:undefined
            let latestAvailable=Infinity
            if(following){
                const followingTime=edits[following.callsign]?.target??oldByCallsign.get(following.callsign)?.sta??accepted(following)
                const plan=windConfig(effectiveConfig(config,followingTime),following.arrival,winds,now)
                latestAvailable=followingTime-ms(Math.max(plan.rates[runway],wakeInterval(f.wake,following.wake,runway,plan)))-
                    ms((f.slotAfter+following.slotBefore)*60)
            }
            const releaseStableForecast=!!stableSlot&&(lowTrafficRefresh||stableSlot.time<=old!.sta+1||confirmedLater&&stableSlot.time<=latestAvailable+1)
            if(releaseStableForecast){
                if(lowTrafficRefresh||confirmedLater)f.eta=f.liveBufferedEta!
                f.stableTiming={at:now,baselineAt:f.euroscopeBaseline!.at,runway,ff:f.ff,eta:f.liveBufferedEta!,etaFf:f.etaFf}
                f.planningEta=f.liveBufferedEta!;f.planningEtaCandidate=undefined
                f.stableForecastCandidate=undefined
                arrivalConfig=stableSlot!.plan;acceptedRate=stableSlot!.rate;gap=stableSlot!.gap
                planKey=JSON.stringify([runway,acceptedRate,config.slots,f.slotBefore,f.slotAfter])
            }
            const holdTma=!f.feederDelivery&&!releaseUpstream&&!releaseStableForecast&&!corrected.has(f.callsign)&&f.state>=1&&!!old&&old.mode==='sequenced'&&old.state>=1&&old.runway===f.runway&&!f.missedRecovery&&!old.missedRecovery&&!recomputed&&!explicitlyReordered&&!planChanged&&!closureMoved&&!leaderReplanned&&!targetRemoved&&!inconsistentHistory&&!releaseDelay
            const protectedFollower=!!old&&old.state>=1&&f.state===1&&fixed.slice(i+1).some(p=>p.state>=2&&(oldByCallsign.get(p.callsign)?.state??0)>=2)&&!recomputed&&!planChanged&&!explicitlyReordered&&(edits[fixed[i+1].callsign]?.changedAt||0)<(previous?.timestamp??0)
            let anchor=edits[f.callsign]?.target ?? (tmaProtected&&!explicitlyReordered||protectedBase?beforeClosure:reference)
            const modelTiming=['star-distance','vector-profile','final-position'].includes(f.predictionSource??'')
            // A frozen automatic slot carries spacing constraints, not the
            // old delay as an independent demand. Keep manual targets fixed;
            // update the automatic baseline using the filtered trajectory.
            const repairFrozen=f.state===3&&!!f.trajectory&&edits[f.callsign]?.target===undefined&&!f.missedRecovery
            const automaticTiming=!holdTma&&f.state>=1&&(f.state<3||repairFrozen)&&(f.state>=2||modelTiming)&&!f.missedRecovery&&edits[f.callsign]?.target===undefined&&!selectedClosure&&
                (old?.tmaTiming?.instructionSource!=='manual'||edits[f.callsign]?.targetKind==='sequence')
            if(automaticTiming)anchor=f.state>=2?f.planningEta!:f.eta
            if((explicitlyReordered||finalReordered||(predecessorChanged&&f.state===0))&&edits[f.callsign]?.target===undefined)anchor=automaticTiming?f.planningEta!:f.eta
            if(['star-distance','vector-profile','final-position'].includes(f.predictionSource??'')&&f.state===1&&edits[f.callsign]?.target===undefined&&!protectedFollower)anchor=f.eta
            if(holdTma)anchor=edits[f.callsign]?.target??old.tmaAssignment?.sta??old.sta
            if(releaseUpstream||corrected.has(f.callsign))anchor=f.liveBufferedEta??f.planningEta??f.eta
            if(releaseStableForecast)anchor=Math.max(f.liveBufferedEta!,stableSlot!.windowStart)
            if(releaseDelay){
                // Capacity flows through the actual earlier predecessor slot.
                // Do not collapse unrelated gaps or move a follower later just
                // because its observational ETA changed during this command.
                const released=last&&oldLeader?Math.max(0,oldLeader.sta-last.sta):0
                anchor=Math.min(old.sta,Math.max(f.liveBufferedEta??f.eta,old.sta-Math.min(ms(old.delay),released)))
            }
            // The confirmed model replaces the old prediction, not the
            // historical spacing work. Current traffic and closures are
            // allocated below against this newly accepted natural time.
            if(f.initialProfile?.appliedAt===now)anchor=Math.max(anchor,f.eta)
            if(f.feederDelivery)anchor=f.etaFf+ms(f.feederDelivery.seconds)
            if(selectedClosure&&closurePosition?.side==='before')anchor=Math.min(anchor,selectedClosure.begin-1)
            const rateGap=ms(acceptedRate)+ms(((last?.slotAfter||0)+f.slotBefore)*60)
            const transfer = Math.max(0,f.feederDelivery?ms(f.feederDelivery.seconds):f.motionTiming?.held&&old?old.sta-old.staFf:releaseStableForecast?liveTransfer!:releaseUpstream?(f.liveBufferedEta??f.eta)-f.etaFf:provisionalTimings.has(f.callsign)?f.eta-f.etaFf:holdTma&&old&&!f.passedFeeder?old.sta-old.staFf:f.stableTiming?f.stableTiming.eta-f.stableTiming.etaFf:f.euroscopeBaseline?f.euroscopeBaseline.eta-f.euroscopeBaseline.etaFf:f.eta-f.etaFf)
            const feederLeader=f.distanceProfile&&!f.passedFeeder?feederLeaders.get(f.ff):undefined
            const feederMinimum=feederLeader?feederLeader.staFf+rateGap+transfer:-Infinity
            const minimumForPlan=holdTma&&f.minimumArrivalSource!=='resume'?f.runwayAvailableFrom??-Infinity:f.minimumArrival
            const unconstrainedBase=Math.max(anchor,minimumForPlan,last?last.sta-(last.closureDelayMs||0)-(tmaProtected?last.wakeDelayMs||0:0)+(tmaProtected?rateGap:gap):-Infinity)
            const baseSta=Math.max(unconstrainedBase,feederMinimum)
            f.feederDelayMs=Math.max(0,feederMinimum-unconstrainedBase)
            const wakeSta=Math.max(baseSta,last?last.sta-(last.closureDelayMs||0)+gap:-Infinity)
            f.wakeDelayMs=tmaProtected?wakeSta-baseSta:0
            f.rateDelayMs=tmaProtected?Math.max(0,baseSta-Math.max(anchor,f.minimumArrival)):0
            const demand=Math.max(wakeSta,last?last.sta+gap:-Infinity,selectedClosure&&closurePosition?.side==='after'?selectedClosure.end:-Infinity)
            const entry=feederScheduled(f)?entrySlot(demand,transfer,f,entryReservations.get(f.ff)??[],config,ms(acceptedRate)):undefined
            f.sta=entry?.time??afterSlots(demand,runway,config)
            if(entry)f.feederDelayMs+=entry.feederDelay
            f.closurePosition=selectedClosure?closurePosition:undefined
            f.closureDelayMs=entry?.closureDelay??f.sta-wakeSta
            f.spacingConflict=!!last && f.sta<last.sta+gap-1
            f.staFf = f.passedFeeder ? old?.staFf ?? f.etaFf : (f.distanceProfile||config.timingModel==='euroscope-buffer'&&feederScheduled(f)||releaseUpstream||releaseStableForecast||corrected.has(f.callsign)) ? f.sta-transfer : old && old.state>=1 && f.state>=1 && !recomputed && !nonClosurePlanChanged ? old.staFf+(f.sta-old.sta) : f.sta - transfer
            if(holdTma&&old&&!f.passedFeeder)f.staFf=old.staFf+(f.sta-old.sta)+(!old.euroscopeBaseline?.feederBuffered&&f.euroscopeBaseline?.feederBuffered?ms((f.euroscopeBaseline.feederBufferMinutes??f.euroscopeBaseline.bufferMinutes)*60):0)
            // Until abeam, the last actual feeder slot is a reference. Moving
            // the runway slot cannot retime a fix this flight will not cross.
            if(f.feederGuidanceBypassed&&old?.ff===f.ff)f.staFf=old.staFf
            if(f.distanceProfile&&!f.passedFeeder)feederLeaders.set(f.ff,f)
            if(feederScheduled(f)){const reservations=entryReservations.get(f.ff)??[];const index=reservations.findIndex(p=>p.callsign===f.callsign);if(index>=0)reservations.splice(index,1);reservations.push(f);entryReservations.set(f.ff,reservations)}
            if(old?.automaticGainSeconds&&f.sta<f.eta&&f.state<=1&&!f.passedFeeder)f.automaticGainSeconds=(f.eta-f.sta)/1000
            f.runwayDelay = Math.round((f.sta - f.eta) / 1000)
            // A controller's protected sequence change carries existing work
            // into the new slot. Only subsequent prediction/spacing changes
            // become additional gain/loss, rather than the slot exchange itself.
            f.reorderTiming = !recomputed && old?.runway===f.runway ? old.reorderTiming : undefined
            if(f.state>=2 && old && explicitlyReordered && edits[f.callsign]?.target!==undefined)
                f.reorderTiming={eta:f.eta,scheduled:edits[f.callsign].target!,delay:old.delay}
            f.delay = f.reorderTiming ? Math.round(f.reorderTiming.delay + (f.sta-f.reorderTiming.scheduled-f.eta+f.reorderTiming.eta)/1000) : f.runwayDelay
            // Once the feeder has been crossed, route/vector ETA updates are
            // observation only. Preserve the accepted instruction through a
            // sequence edit; publish only closure and extra wake constraints.
            if(tmaProtected){
                const priorBase=old.delay-Math.round(((old.closureDelayMs||0)+(old.wakeDelayMs||0)+(old.rateDelayMs||0))/1000)
                const manual=edits[f.callsign]?.target!==undefined
                const binding=old.minimumArrival>old.eta||!!old.feederDelayMs||!!old.separation&&old.separation.scheduledSeconds<=Math.max(old.separation.rateSeconds,old.separation.wakeSeconds)+1
                let source=old.tmaTiming?.instructionSource??(priorBase>0&&binding&&explicitlyReordered?'constraint':manual?'manual':priorBase>0&&binding?'constraint':'none')
                let baseline=old.tmaTiming?.instructionSource?old.tmaTiming.delay:manual?priorBase:priorBase>0&&binding?priorBase:0
                // An earlier TMA slot can satisfy an existing lose instruction.
                // Moving later within committed slots does not invent new work;
                // actual closure/wake/rate constraints are calculated separately.
                let slotInstruction=false
                if(explicitlyReordered&&edits[f.callsign]?.target!==undefined&&!selectedClosure&&(source!=='manual'||baseline===0)){
                    const slot=previous?.flights.find(p=>p.mode==='sequenced'&&p.state>=2&&p.order===i&&`${p.arrival}/${p.runway}`===runway)
                    if(slot){
                        const work=slot.delay-Math.round((slot.closureDelayMs||0)/1000)
                        const bindingSlot=slot.minimumArrival>slot.eta||!!slot.feederDelayMs||!!slot.separation&&slot.separation.scheduledSeconds<=Math.max(slot.separation.rateSeconds,slot.separation.wakeSeconds)+1
                        const storedSource=slot.tmaTiming?.instructionSource??(work>0&&bindingSlot?'constraint':'none')
                        const slotSource=storedSource==='none'&&((slot.rateDelayMs||0)+(slot.wakeDelayMs||0)>0)?'constraint':storedSource
                        if(slotSource==='constraint'||source==='constraint'||(old.rateDelayMs||0)+(old.wakeDelayMs||0)>0){
                            baseline=slotSource==='constraint'?Math.max(0,work):0
                            source=baseline>0?'constraint':'none';slotInstruction=true
                        }
                    }
                }
                const referenceSta=old.tmaTiming?.referenceSta??beforeClosure
                const referenceDelay=old.tmaTiming?.referenceDelay??baseline
                if(!slotInstruction&&f.passedFeeder&&explicitlyReordered&&edits[f.callsign]?.target!==undefined&&!selectedClosure&&referenceDelay>0)
                    baseline=Math.max(0,referenceDelay+Math.min(0,Math.round((edits[f.callsign].target!-referenceSta)/1000)))
                const referenceSource=old.tmaTiming?.referenceSource??source
                f.tmaTiming={delay:baseline,rateSeconds:acceptedRate,instructionSource:baseline===0?'none':source==='none'?referenceSource:source,referenceSta,referenceDelay,referenceSource}
                f.delay=f.tmaTiming.delay+Math.round(((f.closureDelayMs||0)+(f.wakeDelayMs||0)+(f.rateDelayMs||0))/1000)
                if(old.tmaTiming&&Math.abs(f.sta-old.sta)<1000&&!planChanged&&!explicitlyReordered&&!predecessorChanged&&(!last||(edits[last.callsign]?.changedAt||0)<previous!.timestamp))f.delay=old.delay
            }
            if(automaticTiming&&f.state>=2&&!recomputed){
                // Recompute automatic work from today's constraints. Never
                // recycle a previous constraint as a new independent anchor.
                f.delay=Math.max(0,Math.round((f.sta-f.planningEta!)/1000))
                const independentWork=Math.max(0,f.delay-Math.round(((f.closureDelayMs||0)+(f.rateDelayMs||0)+(f.wakeDelayMs||0))/1000))
                f.tmaTiming={delay:independentWork,rateSeconds:acceptedRate,instructionSource:f.delay>0?'constraint':'none',referenceSta:f.sta,referenceDelay:f.delay,referenceSource:f.delay>0?'constraint':'none'}
                f.reorderTiming=undefined
            }
            if(releaseDelay){
                f.delay=Math.max(0,Math.round((f.sta-(f.liveBufferedEta??f.eta))/1000))
                f.tmaTiming={delay:f.delay,rateSeconds:acceptedRate,instructionSource:f.delay>0?'constraint':'none',referenceSta:f.sta,referenceDelay:f.delay,referenceSource:f.delay>0?'constraint':'none'}
                f.reorderTiming=undefined
            }
            if(f.trajectory&&f.state===2&&edits[f.callsign]?.target!==undefined){
                // A live trajectory makes the remaining work observable.
                // Preserve the manual slot, not an instruction already flown.
                f.delay=Math.round((f.sta-f.planningEta!)/1000)
            }
            if(f.trajectory&&f.state===3&&!f.missedRecovery){
                // Frozen holds the target. Current spacing work is not added
                // a second time to the instruction inherited at promotion.
                const remainingWork=Math.round((f.sta-f.planningEta!)/1000)
                f.delay=edits[f.callsign]?.target!==undefined?remainingWork:Math.max(0,remainingWork)
            }
            if(holdTma&&edits[f.callsign]?.target===undefined){
                const assigned=old.tmaAssignment?.sta??old.sta
                const remaining=Math.max(0,Math.round((assigned-(f.planningEta??f.eta))/1000))
                const extra=Math.max(0,Math.round((f.sta-assigned)/1000))
                // Observations can show absorbed work; they do not issue a
                // new TMA delay or silently move the controller's target.
                f.delay=Math.min(Math.max(0,old.delay),remaining)+extra
                f.reorderTiming=undefined
            }
            // Broad legacy queue edits must not refresh an untouched TMA
            // instruction merely because its incidental rank was renumbered.
            if(tmaProtected&&old&&f.passedFeeder&&!recomputed&&!planChanged&&!closureMoved&&!releaseDelay&&
                Math.abs(f.sta-old.sta)<1000&&edits[f.callsign]?.target===old.appliedTarget){
                f.delay=old.delay
                f.tmaTiming=old.tmaTiming?{...old.tmaTiming}:f.tmaTiming
            }
            const unsupportedGain=!!f.trajectory&&f.delay<0&&-f.delay>(f.gainCapacitySeconds??0)
            if(unsupportedGain&&edits[f.callsign]?.target===undefined)f.delay=0
            // EuroScope route EET is minute-resolution. A sub-minute first-slot
            // difference without a constraint is uncertainty, not a holding instruction.
            if(!tmaProtected && !last && !f.closureDelayMs && pMinuteResolution(f) && Math.abs(f.delay)<60 && edits[f.callsign]?.target===undefined &&
                f.minimumArrival<=f.eta && !f.slotBefore && !config.slots.some(s=>s.runway===runway&&s.end>f.eta&&s.begin<=f.sta)) f.delay=0
            // A held Stable estimate is not a controller-issued lose
            // instruction when no current constraint requires the difference.
            if(!tmaProtected&&f.state>=1&&f.delay>0&&edits[f.callsign]?.target===undefined&&!f.closureDelayMs&&!f.feederDelayMs&&!f.slotBefore&&
                f.minimumArrival<=f.eta&&(!last||last.sta+gap<=f.eta))f.delay=0
            if(f.missedRecovery)f.delay=Math.round(((f.closureDelayMs||0)+(f.wakeDelayMs||0)+(f.rateDelayMs||0))/1000)
            const refresh=(edits[f.callsign]?.refreshDelayAt??0)>(old?.refreshedDelayAt??0)
            if(refresh&&!f.missedRecovery)f.delay=Math.round(((f.passedFeeder?f.sta:f.staFf)-(f.passedFeeder?f.liveBufferedEta??f.eta:f.etaFf))/1000)
            else if(holdTma&&old&&f.state>=2&&old.state>=1)f.delay=old.delay+Math.max(0,Math.round((f.sta-old.sta)/1000))
            const manualTimeChanged=!!f.euroscopeBaseline&&!!old&&edits[f.callsign]?.target!==undefined&&edits[f.callsign]?.targetKind!=='sequence'&&freshEdit(f.callsign)&&old.appliedTarget!==edits[f.callsign]?.target
            if(manualTimeChanged)f.delay=Math.round(((f.passedFeeder?f.sta:f.staFf)-(f.passedFeeder?f.liveBufferedEta??f.eta:f.etaFf))/1000)
            f.refreshedDelayAt=edits[f.callsign]?.refreshDelayAt??old?.refreshedDelayAt??0
            // Older histories did not store initial allocations. Leave them
            // unavailable rather than relabelling the current slot as initial.
            f.initialSta=old?.initialSta??(!old||old.issue?f.sta:undefined);f.initialStaFf=old?.initialStaFf??(!old||old.issue?f.staFf:undefined)
            f.originalAssignedSta=recomputed||old?.runway!==f.runway?f.sta:old?.originalAssignedSta??old?.sta??f.sta
            if(!f.passedFeeder&&f.state<=1){const feederWork=Math.round((f.staFf-f.etaFf)/1000);f.delay=feederWork}
            if(f.initialProfile?.pending&&f.initialProfile.candidateSince!==undefined&&edits[f.callsign]?.target===undefined){
                // Confirming a replacement model does not reserve historical
                // work again. Limit guidance to the assigned feeder difference
                // backed by a constraint which is still present now.
                const live=f.liveBufferedEta??f.eta
                const spacingWork=last?Math.max(0,(last.sta+gap-live)/1000):0
                const constraintWork=Math.max(spacingWork,(f.closureDelayMs??0)/1000,(f.feederDelayMs??0)/1000,(f.minimumArrival-live)/1000,0)
                f.delay=Math.min(Math.max(0,Math.round((f.staFf-f.etaFf)/1000)),Math.ceil(constraintWork))
            }
            if(f.feederEtaAvailable===false&&!f.passedFeeder&&old&&!recomputed)f.delay=old.delay+Math.round((f.staFf-old.staFf)/1000)
            // A feeder hold is still upstream delivery work. Count down to
            // the protected crossing slot using the current trip back to the
            // fix, rather than a racetrack FLEG or the pre-hold instruction.
            if(f.feederObservationSource==='holding')f.delay=Math.max(0,Math.round((f.staFf-f.etaFf)/1000))
            if(f.motionTiming?.held&&old&&!freshEdit(f.callsign)&&!recomputed&&old.runway===f.runway)
                f.delay=old.delay+Math.round(((f.passedFeeder?f.sta:f.staFf)-(f.passedFeeder?old.sta:old.staFf))/1000)
            if(f.routeTimingQuarantined&&old&&!freshEdit(f.callsign)&&!recomputed&&old.runway===f.runway&&f.feederObservationSource!=='holding')
                f.delay=old.delay+Math.round(((f.passedFeeder?f.sta:f.staFf)-(f.passedFeeder?old.sta:old.staFf))/1000)
            // Superstable protects the crossing slot, not work already flown.
            // A fresh feeder ETA can consume that work during normal vectors
            // or speed control without moving any accepted sequence time.
            if(config.timingModel==='euroscope-buffer'&&input.source!=='DEMO'&&!f.passedFeeder&&f.state>=2&&f.state<=3&&
                f.feederGuidanceAvailable===true&&f.feederEtaAvailable!==false&&!f.lost&&!f.issue&&f.speedDataValid!==false&&
                !f.motionTiming?.held&&!f.routeTimingQuarantined&&!f.topskyHoldingPoint&&f.feederObservationSource!=='holding'&&
                Number.isFinite(f.etaFf)&&Number.isFinite(f.staFf)){
                // New spacing can add real work while the original instruction
                // is being absorbed. A calibration change alone cannot add it.
                const accepted=old&&!recomputed&&!explicitlyReordered&&!freshEdit(f.callsign)&&old.runway===f.runway?
                    Math.max(f.delay,Math.max(0,old.delay+Math.round((f.staFf-old.staFf)/1000))):f.delay
                const currentWork=Math.round((f.staFf-f.etaFf)/1000)
                if(accepted>0)f.delay=Math.min(accepted,Math.max(0,currentWork))
                else if(f.delay<0&&currentWork>=0)f.delay=currentWork
            }
            if(f.feederGuidanceBypassed&&recomputed)f.delay=0
            if(f.landingEtaAvailable===false){f.delay=0;f.totalDelay=0;f.runwayDelay=0}
            f.maximumDelayExceeded=!f.passedFeeder&&!f.feederGuidanceBypassed&&edits[f.callsign]?.maximumDelayMinutes!==undefined&&f.delay>edits[f.callsign].maximumDelayMinutes!*60
            f.planningDelaySeconds=f.delay
            if(!f.spacingActive&&edits[f.callsign]?.target===undefined)f.delay=0
            f.separation=last?{leader:last.callsign,wakeNm:wakeDistanceNm(last.wake,f.wake),wakeSeconds:wakeInterval(last.wake,f.wake,runway,arrivalConfig),rateSeconds:acceptedRate,scheduledSeconds:(f.sta-last.sta)/1000}:undefined
            const constraints:string[]=[]
            if(edits[f.callsign]?.order!==undefined)constraints.push('controller sequence order')
            if(holdTma)constraints.push('accepted TMA assignment; Recompute refreshes time')
            if(f.feederGuidanceBypassed)constraints.push('feeder bypassed; retain the assigned time as a reference until abeam')
            else if(f.feederEtaAvailable===false&&f.feederGuidanceAvailable!==false)constraints.push('crossing ETA unavailable; previous instruction retained')
            if(corrected.has(f.callsign))constraints.push('automatic order reconciled after sustained trajectory inversion')
            if(confirmedLater&&releaseStableForecast)constraints.push('upstream slot updated from sustained flight timing')
            if(unsupportedGain)constraints.push('requested gain exceeds current capability estimate; controller review required')
            if(edits[f.callsign]?.target!==undefined)constraints.push('manual time / slot')
            if((f.runwayAvailableFrom??0)>f.eta)constraints.push('planned runway availability')
            else if(f.minimumArrival>f.eta)constraints.push('new / resumed flight minimum')
            if(f.slotBefore||last?.slotAfter)constraints.push('controller inserted interval')
            if(f.feederDelayMs)constraints.push('entry flow spacing')
            if(f.feederDelivery)constraints.push('planned feeder delivery after runway gap')
            if(f.closureDelayMs)constraints.push('runway closure')
            if(last&&f.sta>=last.sta+gap-1&&Math.abs(f.sta-last.sta-gap)<1000)constraints.push(gap>rateGap?'wake separation':'runway arrival rate')
            if(f.automaticGainSeconds)constraints.push('feasible gain to relieve following aircraft')
            const guidanceReference=f.state>=2&&f.trajectory?f.planningEta!:f.eta
            if(f.state===3&&f.sta<guidanceReference-30000)constraints.push('frozen target earlier than current prediction; controller review required')
            const expiredGain=expiredAutomaticFeederGain(f)
            if(expiredGain){
                f.line0Suppressed=true
                constraints.push('automatic gain suppressed after scheduled feeder crossing time')
            }
            const instruction=expiredGain||f.feederGuidanceBypassed?0:f.delay
            f.guidance={point:f.passedFeeder?'runway threshold':f.ff,predicted:f.passedFeeder?f.liveBufferedEta??f.eta:f.etaFf,scheduled:f.passedFeeder?f.sta:f.staFf,reference:holdTma&&edits[f.callsign]?.target===undefined?(f.passedFeeder?f.sta:f.staFf)-ms(f.delay):f.passedFeeder?guidanceReference:guidanceReference-(f.eta-f.etaFf),instructionSeconds:instruction,policy:holdTma?'accepted allocation; live prediction observational':f.state>=2&&f.trajectory?'filtered trajectory reference':tmaProtected?'accepted instruction policy':'current trajectory',constraints,earliestPlanningTime:f.eta-ms(f.gainCapacitySeconds??0),validUntil:now+15000,absorption:instruction<0?{mode:'gain'}:instruction===0?{mode:'none'}:instruction<=150?{mode:'speed-or-vectors',maxIas:250}:{mode:'holding',maxIas:230}}
            f.totalDelay = Math.round((f.staFf - f.etaFf) / 1000)
            if(f.passedFeeder&&f.guidance){f.guidance.instructionSeconds=0;f.guidance.policy='TMA sequence only';f.guidance.absorption={mode:'none'}}
            else if(f.feederGuidanceAvailable===false&&f.guidance){f.guidance.instructionSeconds=0;f.guidance.absorption={mode:'none'}}
            f.order = i
            f.planKey=planKey
            if(f.state===3&&f.sta-now>ms((config.frozenMinutes+(old?.state===3?1:0))*60))f.state=2
            if(f.passedFeeder)f.tmaAssignment=holdTma&&old.tmaAssignment&&Math.abs(f.sta-old.tmaAssignment.sta)<1?old.tmaAssignment:{at:now,sta:f.sta,instruction:f.delay}
            else f.tmaAssignment=undefined
            if(f.state>=2)f.committedSta=!automaticTiming&&old?.committedSta!==undefined&&!planChanged&&!explicitlyReordered&&!recomputed?old.committedSta:f.sta
            last = f
        }
    }
    const landings=(previous?.landings||[]).filter(l=>l.runway.startsWith('ESSA/')&&now-l.time<=1800000)
    for(const f of flights)if(f.state===4&&oldByCallsign.get(f.callsign)?.state!==4 && !landings.some(l=>l.callsign===f.callsign&&(now-l.time<600000&&l.time>=(f.recoveryStartedAt??0)||l.time===Math.min(now,f.sta))))
        landings.push({callsign:f.callsign,runway:f.landingRunway??edits[f.callsign]?.runway??`${f.arrival}/${f.runway}`,time:Math.min(now,f.sta)})
    const wind=windConfig(currentConfig,'ESSA',winds,now)
    const visibleFlights=flights.filter(f=>f.state!==4||now-f.sta<300000),visibleCalls=new Set(visibleFlights.map(f=>f.callsign))
    // Expose the latest valid estimate only after allocation. STA, STA-FF,
    // captured history and accepted instructions retain their scheduling anchors.
    if(config.timingModel==='euroscope-buffer'&&input.source!=='DEMO')for(const f of visibleFlights)
        if(f.euroscopeBaseline&&!manualCalls.has(f.callsign)){
            f.eta=f.state!==4&&f.liveBufferedEta!==undefined?f.liveBufferedEta:previousEtas.get(f.callsign)??f.eta
            if(f.state!==4&&f.landingEtaAvailable!==false)f.runwayDelay=Math.round((f.sta-f.eta)/1000)
        }
    const unlisted=input.flights.filter(f=>!visibleCalls.has(f.callsign))
    return { retiredLiveEdits:lifecycle.retired,trafficModes,automaticCorrections:automaticCorrections.length?automaticCorrections:undefined,transientFlights:Object.keys(transientFlights).length?transientFlights:undefined,feederPassages:Object.keys(feederPassages).length?feederPassages:undefined,retiredManualFlights:Object.keys(reservations.retired).length?reservations.retired:undefined, timestamp: now, source: input.source,simulation:input.simulation, flights:visibleFlights,terminatedCallsigns:input.terminatedCallsigns,knownFlights:input.knownFlights, diagnostics, slotsKey, winds,grounded,observedCallsigns:input.flights.map(f=>f.callsign),runways:input.runways,activeRunways:input.activeRunways,unlistedTelemetry:unlisted.length?unlisted:undefined,
        wind:{direction:wind.surfaceWindDirection,speed:wind.surfaceWindSpeed,auto:config.surfaceWindAuto!==false},landings }
}

function pMinuteResolution(f:EngineFlight){return f.predictionSource==='route' && f.landingSeconds%60===0 && f.route.every(r=>r.seconds%60===0)}
/** Runway slot differences remain planner data; TMA aircraft receive sequence times only. */
function knownInstructionFeeder(f:Pick<EngineFlight,'arrival'|'ff'>){return FEEDERS.some(g=>g.airport===f.arrival&&(g.fixes as readonly string[]).includes(f.ff))}
function credibleFeederInstruction(f:EngineFlight){
    if(!knownInstructionFeeder(f))return false
    if(f.feederGuidanceAvailable!==undefined)return f.feederGuidanceAvailable
    if(f.feederEtaAvailable!==false)return Number.isFinite(f.etaFf)&&Number.isFinite(f.staFf)
    // Older checkpoints have no explicit availability bit. A known crossing
    // captured in the future is credible; a capture-time placeholder is not.
    const baseline=f.euroscopeBaseline
    return !!baseline&&Number.isFinite(baseline.etaFf)&&Number.isFinite(baseline.at)&&baseline.etaFf>baseline.at+1
}
/** Preserve the allocation and its discrepancy when the crossing can no longer be gained. */
export function expiredAutomaticFeederGain(f:EngineFlight){
    return !f.passedFeeder&&f.delay<0&&f.appliedTarget===undefined&&f.staFf<=f.lastSeen
}
export function controllerInstructionSeconds(f:EngineFlight){return f.passedFeeder||f.feederGuidanceBypassed||expiredAutomaticFeederGain(f)||!credibleFeederInstruction(f)?0:f.delay}
export function showsAccFeederTime(f:EngineFlight){return !f.feederGuidanceBypassed||!f.passedFeeder&&f.feederGuidanceAvailable===true}
export function controllerLandingEta(f:EngineFlight){
    const activeDirect=!!f.direct&&f.landingPrediction?.directClearance?.point===f.direct
    const observedShortcut=f.feederGuidanceBypassed||activeDirect||f.landingPrediction?.method==='vector-position'
    return observedShortcut?f.liveBufferedEta??f.eta:f.eta
}
export function euroscopeInstruction(f:EngineFlight){return f.landingEtaAvailable===false||f.line0Suppressed||f.state===4?0:controllerInstructionSeconds(f)}
export function displayedInstructionSeconds(seconds:number){return (seconds<0?-Math.ceil(Math.abs(seconds)/60):Math.floor(seconds/60))*60}
export function delayLabel(seconds: number) {
    const minutes=seconds<0?Math.ceil(Math.abs(seconds)/60):Math.floor(seconds/60)
    return minutes===0?'':`${seconds<0?'-':''}${minutes}`
}
export function toJuhaSequence(snapshot: EngineSnapshot, config: EngineConfig, edits: Record<string, FlightEdit>) {
    config = windConfig(effectiveConfig(config,snapshot.timestamp),'ESSA',snapshot.winds,snapshot.timestamp)
    const sec = (time: number) => Math.round(time / 1000)
    return {
        data: { icao: 'ESSA', source: snapshot.source, timestamp: sec(snapshot.timestamp) },
        wind: { '10k_deg': -1, '10k_kts': -1, sfc_deg: config.surfaceWindDirection, sfc_kts: config.surfaceWindSpeed, sfc_auto: config.surfaceWindAuto!==false },
        airports: ['ESSA'].map(icao => ({ icao, color: '13158600' })),
        runways: RUNWAYS.filter(r=>r.startsWith('ESSA/')).map(r => ({ icao: r.split('/')[0], id: r.split('/')[1], active: config.active.includes(r),
            rate: config.rates[r], color: 13158600, slots: config.slots.filter(s => s.runway === r).map(s => ({ begin: sec(s.begin), end: sec(s.end) })) })),
        feeders: FEEDERS.filter(f=>f.airport==='ESSA').map(f => ({ icao: f.airport, name: f.name, id: f.id, fixes: [...f.fixes], color: 13158600 })),
        sequence: snapshot.flights.filter(f => f.landingEtaAvailable!==false&&f.arrival==='ESSA' && f.mode === 'sequenced' && !f.issue && !f.lost).map(f => ({
            callsign: f.callsign, atyp: f.aircraft, wtc: f.wake, adep: f.departure, ades: f.arrival,
            initial_eta: sec(f.initialEta), rwy: (edits[f.callsign]?.runway || `${f.arrival}/${f.runway}`).split('/')[1],
            rwy_seq: f.order, feeder_group: f.feeder, ff: f.ff, sta_ff: sec(f.staFf), ttlttg_ff: displayedInstructionSeconds(euroscopeInstruction(f)),
            eet_ff: f.passedFeeder?Math.min(-1/60,(f.etaFf-snapshot.timestamp)/60000):(f.etaFf - snapshot.timestamp) / 60000, eet_rwy: (f.sta - snapshot.timestamp) / 1000,
            eet_ff_to_rwy: Math.max(0, (f.eta - f.etaFf) / 1000), eet_ades: (f.eta - snapshot.timestamp) / 1000,
            state: f.state, delay_total: f.totalDelay, lost: f.lost, slot_before: f.slotBefore, slot_after: f.slotAfter,
        })),
    }
}

export function toTopSkySequence(snapshot:EngineSnapshot,config:EngineConfig,edits:Record<string,FlightEdit>){
    // TopSky may display a numeric zero as G00. Omit obsolete feeder rows from
    // the complete local replacement message; keep shared sequence data intact.
    return toJuhaSequence({...snapshot,flights:snapshot.flights.filter(f=>!f.passedFeeder&&!f.line0Suppressed&&!expiredAutomaticFeederGain(f)&&f.state!==4)},config,edits)
}








