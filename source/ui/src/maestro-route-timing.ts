import type {TelemetryFlight,EngineConfig} from './maestro-engine'
import {distanceNm,STAR_RUNWAYS,STAR_FEEDERS,matchStarProfile} from './maestro-star-prediction'
import {finalPosition,headingDifference,bearingBetween,localPosition} from './maestro-geometry'
import {iasToTas,machToTas,performanceAt,aircraftType} from './maestro-aircraft-performance'
import {bundledPhaseReferences,type PhaseReferences} from './maestro-phase-references'
import phaseData from './data/eurocontrol-phase-profiles.json'

// Validated once at module load; no network, files or database queries in EuroScope.
export const PHASE_REFERENCES:PhaseReferences=bundledPhaseReferences(phaseData)
export interface RouteTiming {
 seconds:number;distanceNm:number;beforeFeederNm:number;afterFeederSeconds:number;entryGroundspeed:number
 feeder?:{name:string;seconds:number;distanceNm:number}
 profile:{type:string;source:string;observedSpeedRatio:number}
}
export interface AssumedApproach {profileId:string;feeder:string;runway:string;terminalDistanceNm:number;basis:'published-star-distance'}
interface TimingGeometry {distanceNm:number;feeder?:{name:string;distanceNm:number}}
const positioned=(p:any)=>Number.isFinite(p?.latitude)&&Math.abs(p.latitude)<=90&&Number.isFinite(p?.longitude)&&Math.abs(p.longitude)<=180
const feeders=['ELTOK','NILUG','XILAN','VACRA']
const clamp=(v:number,a:number,b:number)=>Math.max(a,Math.min(b,v))
// All speeds use the same units. The route integrator supplies TAS at each
// altitude; tests can also exercise the distance stages directly in IAS.
export function distanceGatedApproachSpeed(remainingNm:number,phaseSpeed:number,approachSpeed:number,landingSpeed:number){
 if(!Number.isFinite(remainingNm)||remainingNm<0||![phaseSpeed,approachSpeed,landingSpeed].every(v=>Number.isFinite(v)&&v>0))return undefined
 const approach=Math.min(phaseSpeed,approachSpeed),landing=Math.min(approach,landingSpeed)
 if(remainingNm>=12)return phaseSpeed
 if(remainingNm>8)return approach+(phaseSpeed-approach)*(remainingNm-8)/4
 if(remainingNm>4)return landing+(approach-landing)*(remainingNm-4)/4
 return landing
}
const timingEligible=(p:TelemetryFlight)=>p.arrival==='ESSA'&&!(p.assignedHeading&&p.assignedHeading>0)&&!p.routeProblem&&p.speedDataValid!==false&&
 Number.isFinite(p.altitude)&&p.altitude>=350&&p.altitude<=60000&&Number.isFinite(p.groundspeed)&&p.groundspeed>=60&&p.groundspeed<=1200&&
 Number.isFinite(p.verticalSpeed??0)&&(p.verticalSpeed??0)<=300
function directApproachPoints(p:TelemetryFlight){
 // The SDK can append the cleared approach after an obsolete threshold.
 // Require the remaining route to show a join onto this runway's final.
 if(p.arrival!=='ESSA'||!p.direct||(p.assignedHeading??0)>0||p.topskyHoldingPoint||p.topskyMissedApproach)return undefined
 const threshold=p.threshold??STAR_RUNWAYS[p.runway]
 const start=p.route.findIndex(q=>q.name===p.direct&&q.seconds>=0)
 if(!positioned(threshold)||!Number.isFinite(threshold?.heading)||start<0)return undefined
 const points=p.route.slice(start).filter(q=>q.seconds>=0&&q.name!==p.arrival)
 if(!points.length||!points.every(positioned))return undefined
 let along=Infinity
 for(const [index,point] of points.entries()){
  const relative=finalPosition(point as any,threshold!)
  if(relative.along<1||relative.along>30||relative.along>=along)return undefined
  const onFinal=Math.abs(relative.cross)<=.5&&headingDifference(bearingBetween(point as any,threshold!),threshold!.heading)<=10
  // An explicit base fix can precede a published final fix already present
  // in the route. An isolated off-centreline direct has no observed join.
  if(!onFinal&&(index!==0||points.length<2||Math.abs(relative.cross)>12))return undefined
  along=relative.along
 }
 return [...points,{name:`SA${p.runway}`,seconds:0,latitude:threshold!.latitude,longitude:threshold!.longitude}]
}
export function remainingRoute(p:TelemetryFlight){
 if(!positioned(p)||!Array.isArray(p.route)||p.route.length>512||!Number.isFinite(p.positionAgeSeconds??0)||(p.positionAgeSeconds??0)>15)return undefined
 const direct=p.direct?p.route.findIndex(q=>q.name===p.direct&&q.seconds>=0):-1
 const end=p.route.findIndex((q,i)=>q.name===`SA${p.runway}`&&Number.isFinite(q.seconds)&&q.seconds>=0&&i>=direct)
 const points=end>=0?p.route.slice(Math.max(0,direct),end+1).filter(q=>Number.isFinite(q.seconds)&&q.seconds>=0):directApproachPoints(p)
 if(!points?.length||!points.every(positioned))return undefined
 let prior=p,distance=0,feeder:{name:string;distanceNm:number}|undefined
 for(const point of points){
  distance+=distanceNm(prior as any,point as any);prior=point as any
  if(!feeder&&feeders.includes(point.name))feeder={name:point.name,distanceNm:distance}
 }
 if(!Number.isFinite(distance)||distance<=0||distance>1500)return undefined
 return {distanceNm:distance,feeder}
}
export function predictRouteTiming(p:TelemetryFlight,config:EngineConfig,references:PhaseReferences=PHASE_REFERENCES,observedPath?:{distanceNm:number}):RouteTiming|undefined {
 if(!timingEligible(p))return undefined
 const geometry:TimingGeometry|undefined=observedPath&&positioned(p)&&(p.positionAgeSeconds??0)<=15&&Number.isFinite(observedPath.distanceNm)&&observedPath.distanceNm>0&&observedPath.distanceNm<=200?{distanceNm:observedPath.distanceNm,feeder:undefined}:observedPath?undefined:remainingRoute(p)
 return integrateRouteTiming(p,config,references,geometry)
}
/** Planning-only completion when a source has the feeder but no approach yet. */
export function predictAssumedApproachTiming(p:TelemetryFlight,config:EngineConfig):{timing:RouteTiming;assumption:AssumedApproach}|undefined {
 if(!timingEligible(p)||!Array.isArray(p.route)||p.route.length>512||!positioned(p)||(p.positionAgeSeconds??0)>15||p.topskyMissedApproach||
  (p.assignedHeading??0)>0||p.arrivalProfile||(p.star??'').toUpperCase().includes('RNP')||
  p.route.some(q=>/^SA(01L|01R|08|19L|19R|26)$/.test(q.name)))return undefined
 const profile=matchStarProfile(p),threshold=p.threshold??STAR_RUNWAYS[p.runway]
 if(!profile||profile.kind!=='star'||!positioned(threshold))return undefined
 const terminal=profile.ese??profile.vectors
 if(!Number.isFinite(terminal)||terminal!<=0||terminal!>200)return undefined
 const index=p.route.findIndex(q=>q.name===profile.feeder&&q.seconds>=0&&positioned(q))
 if(index<0||p.route.slice(index+1).some(q=>q.seconds>=0&&q.name!==p.arrival))return undefined
 const direct=p.direct?p.route.findIndex(q=>q.name===p.direct&&q.seconds>=0):-1
 if(p.direct&&(direct<0||direct>index))return undefined
 const fix=p.route[index]??STAR_FEEDERS[profile.feeder],a=localPosition(p as any,fix as any),b=localPosition(threshold!,fix as any)
 // A newly discovered aircraft already inside TMA must not be sent back
 // through its filed feeder by this incomplete-route assumption.
 if(distanceNm(p as any,fix as any)<.8||a.x*b.x+a.y*b.y>0&&distanceNm(p as any,threshold!)<distanceNm(fix as any,threshold!)+1)return undefined
 const points=p.route.slice(0,index+1).filter((q,i)=>q.seconds>=0&&(direct<0||i>=direct))
 if(!points.length||!points.every(positioned))return undefined
 let prior=p,before=0
 for(const q of points){before+=distanceNm(prior as any,q as any);prior=q as any}
 const distance=before+terminal!
 if(!Number.isFinite(distance)||distance<=0||distance>1500)return undefined
 const timing=integrateRouteTiming(p,config,PHASE_REFERENCES,{distanceNm:distance,feeder:{name:profile.feeder,distanceNm:before}})
 return timing?{timing,assumption:{profileId:profile.id,feeder:profile.feeder,runway:p.runway,terminalDistanceNm:terminal!,basis:'published-star-distance'}}:undefined
}
function integrateRouteTiming(p:TelemetryFlight,config:EngineConfig,references:PhaseReferences,geometry:TimingGeometry|undefined):RouteTiming|undefined {
 if(!timingEligible(p)||!geometry)return undefined
 const type=aircraftType(p.aircraft),reference=references[type]
 const profile=performanceAt(type,p.altitude,'descent',config.performanceModel)
 if(!reference&&!profile)return undefined
 const distance=geometry.distanceNm,before=geometry.feeder?.distanceNm??0,after=distance-before
 const finalIas=reference?.landingIas??Math.min(config.landingSpeedKnots,p.wake==='L'?110:config.landingSpeedKnots)
 const approachIas=reference?.approachIas??performanceAt(type,3000,'descent',config.performanceModel)?.nominalIas
 if(!approachIas)return undefined
 const nominal=(altitude:number,remaining:number)=>{
  const actual=!reference||!reference.mach&&altitude>22000?performanceAt(type,altitude,'descent',config.performanceModel):undefined
  const approach=reference?.approachIas??approachIas,descent=reference?.descentIas??actual?.nominalIas??approach
  const descentBoundary=reference?.descentToFeet??10000,initialBoundary=reference?.initialDescentToFeet??24000
  // Low altitude supplies a terminal descent speed, not the approach speed.
  // A slow type keeps its own descent reference rather than being raised to
  // 250 IAS. Approach/landing deceleration is gated by remaining route miles.
  const terminal=Math.min(descent,250)
  const descentIas=terminal+(descent-terminal)*clamp((altitude-(descentBoundary-2000))/4000,0,1)
  const lower=iasToTas(descentIas,altitude)
  const high=reference?.mach?machToTas(reference.mach,altitude):actual?.nominalTas??lower
  const tas=reference?lower+(high!-lower)*clamp((altitude-(initialBoundary-2000))/4000,0,1):Math.min(actual?.nominalTas??Infinity,lower)
  if(!tas)return undefined
  return distanceGatedApproachSpeed(remaining,tas,iasToTas(Math.min(180,approach),altitude),iasToTas(finalIas,altitude))
 }
 const phaseInitial=nominal(p.altitude,distance)
 if(!phaseInitial||!Number.isFinite(phaseInitial))return undefined
 const assignedInitial=p.assignedSpeed&&p.assignedSpeed>0?iasToTas(p.assignedSpeed,p.altitude):Infinity
 const machInitial=p.assignedMach&&p.assignedMach>0?machToTas(p.assignedMach/100,p.altitude):Infinity
 // A settled cleared speed supplies the calibration reference. While the
 // aircraft is still faster than a new restriction, anchor to observed GS
 // up to the phase reference so that the future clearance is not scaled by
 // the same excess speed. This remains continuous as GS or a cap changes.
 const clearedInitial=Math.min(phaseInitial,assignedInitial,machInitial)
 const initial=Math.min(phaseInitial,Math.max(clearedInitial,p.groundspeed))
 // This is an observed speed offset, not a measured wind estimate. It also
 // includes simulator/pilot behaviour. Do not infer actual IAS from GS alone.
 const ratio=p.groundspeed/initial
 // A type already slowed to its approach speed far out is still credible.
 // Accept that lower observation only against its type-specific reference or
 // a slower explicit clearance, using the existing confidence range. Keep
 // the timing ratio anchored to actual GS and the same cleared nominal;
 // the integrator's observed-GS cap prevents any assumed acceleration.
 const slowReference=Math.min(initial,iasToTas(Math.min(180,approachIas),p.altitude),assignedInitial,machInitial)
 const slowRatio=p.groundspeed/slowReference
 if(ratio>1.4||ratio<.65&&(slowRatio<.65||slowRatio>1.4))return undefined
 const entryAltitude=geometry.feeder?Math.min(p.altitude,config.starEntryAltitude??18000,Math.max(3000,after*318.4+150)):p.altitude
 // Far from the feeder, do not assume descent begins immediately. Estimate
 // its nominal distance and keep the remaining upstream segment at capture
 // altitude/speed. This avoids spreading a descent over hundreds of miles.
 let descentDistance=0
 for(let altitude=p.altitude;altitude>entryAltitude;){
  const step=Math.min(500,altitude-entryAltitude),mid=altitude-step/2
  const fallbackRate=performanceAt(type,mid,'descent',config.performanceModel)?.descentFpm??config.starDescentRate??1800
  const rate=reference?((mid>24000?reference.highDescentFpm:mid>10000?reference.descentFpm:reference.approachFpm)??fallbackRate):fallbackRate
  descentDistance+=step/Math.max(100,rate)*Math.min(p.groundspeed,(nominal(mid,after+before/2)??p.groundspeed)*ratio)/60
  altitude-=step
 }
 const altitudeAt=(travelled:number)=>geometry.feeder&&travelled<=before?
  p.altitude+(entryAltitude-p.altitude)*clamp((travelled-Math.max(0,before-descentDistance))/Math.max(.01,Math.min(before,descentDistance)),0,1):
  150+(entryAltitude-150)*(distance-travelled)/Math.max(.01,geometry.feeder?after:distance)
 let total=0,feederTime=0
 // Split at the exact feeder distance so landing and feeder estimates share
 // the same integration and position-age correction, without a second buffer.
 for(const [start,end] of geometry.feeder?[[0,before],[before,distance]]:[[0,distance]]){
  const steps=Math.max(1,Math.ceil((end-start)/.25)),leg=(end-start)/steps
  for(let i=0;i<steps;i++){
   const travelled=start+(i+.5)*leg,altitude=altitudeAt(travelled),tas=nominal(altitude,distance-travelled)
   if(!tas||!Number.isFinite(tas))return undefined
   const assigned=p.assignedSpeed&&p.assignedSpeed>0?iasToTas(p.assignedSpeed,altitude):Infinity
   const mach=p.assignedMach&&p.assignedMach>0?machToTas(p.assignedMach/100,altitude):Infinity
   // The observed offset anchors entry timing. Its unknown wind/behaviour
   // components cannot be assumed unchanged through the terminal slowdown.
   const remainingFraction=travelled<=before?1:(distance-travelled)/Math.max(.01,after)
   const speedRatio=1+(ratio-1)*clamp(remainingFraction,0,1)
   const speed=Math.min(p.groundspeed,tas*speedRatio,assigned*speedRatio,mach*speedRatio)
   total+=leg/Math.max(60,speed)*3600
  }
  if(end===before)feederTime=total
 }
 const age=Math.max(0,p.positionAgeSeconds??0),seconds=Math.max(0,total-age)
 if(!Number.isFinite(seconds)||seconds>14400||!Number.isFinite(feederTime))return undefined
 const feeder=geometry.feeder?{...geometry.feeder,seconds:Math.max(0,feederTime-age)}:undefined
 return {seconds,distanceNm:distance,beforeFeederNm:before,afterFeederSeconds:seconds-(feeder?.seconds??0),feeder,
  entryGroundspeed:Math.min(p.groundspeed,(nominal(entryAltitude,after)??p.groundspeed)*ratio,
   (p.assignedSpeed&&p.assignedSpeed>0?iasToTas(p.assignedSpeed,entryAltitude):Infinity)*ratio,
   (p.assignedMach&&p.assignedMach>0?machToTas(p.assignedMach/100,entryAltitude):Infinity)*ratio),
  profile:{type,source:reference?.source??profile!.source,observedSpeedRatio:ratio}}
}
