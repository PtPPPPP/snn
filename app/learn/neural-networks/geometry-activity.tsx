"use client";

import {useCallback,useEffect,useRef,useState} from 'react';
import {clone,coordinate,evaluate,fmt,grid,learningSamples,loss,planeValue,samplesFor,shownPoint,snap,startActivity,trace,type Activity,type CourseState,type Point} from '../../../lib/learning/geometry-course';
import {readHeroLineSnapshot} from '../../../lib/ai-handoff';
import {onNotebookEntry,useLessonFlow} from './lesson-flow';
import {PointField,ReluCharacters,ScoreSurface} from './geometry-figures';
import s from './geometry-course.module.css';

const titles:Record<Activity,string>={
 line:'旋转分类线',sides:'翻转分类方向',score:'计算位置分数',plane:'生成分数面',
 probability:'计算类别概率',loss:'比较样本损失',relu:'比较 Linear 与 ReLU',
};

export function ActivityHeader({title,reset}:{title:string;reset:()=>void}){
 return <div className={s.toolbar}>
  <strong>{title}</strong>
  <button type="button" className={s.reset} onClick={reset}>复位本节</button>
 </div>;
}

export function Slider({label,controlLabel,value,limit,step,onChange,unit=''}:{
 label:string;controlLabel:string;value:number;limit:number;step:number;onChange:(value:number)=>void;unit?:string;
}){
 return <label className={s.range}>
  <span>{label}<output>{fmt(value)}{unit}</output></span>
  <input type="range" aria-label={controlLabel} aria-valuetext={fmt(value)+unit} min={-limit} max={limit} step={step} value={value} onChange={event=>onChange(Number(event.target.value))}/>
 </label>;
}

function Coordinates({input,onChange,id}:{input:Point;onChange:(point:Point)=>void;id:string}){
 return <div className={s.coordinates}>{input.map((value,index)=><label key={index}>x{index?'₂':'₁'} <select aria-label={`${id} 输入 x${index+1}`} value={value} onChange={event=>{const next=[...input] as Point;next[index]=Number(event.target.value);onChange(next);}}>{Array.from({length:9},(_,i)=>i/8).map(v=><option key={v} value={v}>{fmt(coordinate(v))}</option>)}</select></label>)}</div>;
}
export default function GeometryActivity({kind,id}:{kind:Activity;id:string}){
 const flow=useLessonFlow(),root=useRef<HTMLDivElement>(null),entry=useRef<CourseState|null>(null),visible=useRef(false),heroApplied=useRef(false);
 const [state,setState]=useState(()=>startActivity(kind)),current=useRef(state),[count,setCount]=useState(0),[scanning,setScanning]=useState(false),[folded,setFolded]=useState(false),[sample,setSample]=useState(0),[heroSyncedAngle,setHeroSyncedAngle]=useState<number|null>(null);
 const notifyInteraction=useCallback(()=>{root.current?.dispatchEvent(new CustomEvent('snn-lesson-interaction',{bubbles:true}));},[]);
 const initialize=useCallback(()=>{if(entry.current)return current.current;entry.current=clone(current.current);flow.publish(id,current.current);return current.current;},[flow,id]);
 const change=useCallback((producer:(old:CourseState)=>CourseState,fromUser=true)=>{const next=producer(initialize());current.current=next;setState(next);flow.publish(id,next);if(fromUser)notifyInteraction();},[flow,id,initialize,notifyInteraction]);
 useEffect(()=>{const el=root.current;if(!el)return;const stop=onNotebookEntry(el,initialize),observer=new IntersectionObserver(([item])=>{visible.current=item.isIntersecting;if(!item.isIntersecting)setScanning(false);},{threshold:0});observer.observe(el);return()=>{stop();observer.disconnect();};},[initialize]);
 useEffect(()=>{
  if(kind!=='line'||heroApplied.current)return;
  heroApplied.current=true;
  const hero=readHeroLineSnapshot();
  if(!hero||!hero.solved)return;
  const rad=(hero.angleDeg*Math.PI)/180;
  const base=startActivity('line');
  entry.current=clone(base);
  const synced:CourseState={...base,model:{...base.model,linear:[Math.cos(rad),Math.sin(rad),0]}};
  current.current=synced;
  // eslint-disable-next-line react-hooks/set-state-in-effect -- hydrate opening line from solved homepage experiment once
  setState(synced);
  flow.publish(id,synced);
  setHeroSyncedAngle(hero.angleDeg);
 },[flow,id,kind]);
 useEffect(()=>{if(!scanning)return;const timer=window.setTimeout(()=>{if(document.hidden||!visible.current||count>=81){setScanning(false);return;}change(old=>({...old,input:grid[count]}),false);setCount(n=>n+1);},100);return()=>clearTimeout(timer);},[scanning,count,change]);
 const pick=(p:Point)=>change(old=>({...old,input:[snap(p[0]),snap(p[1])]}),true),data=samplesFor(state),training=learningSamples(state),point=training[Math.min(sample,training.length-1)],single=trace(state.model,point.point),t=trace(state.model,state.input),linear=state.model.linear,score=evaluate(state.model,data),angle=Math.round(Math.atan2(linear[1],linear[0])*180/Math.PI),coords=<Coordinates input={state.input} id={id} onChange={pick}/>;
 const sideCount=Math.max(data.filter(p=>p.label?planeValue(linear,p.point)>1e-8:planeValue(linear,p.point)<-1e-8).length,data.filter(p=>p.label?planeValue(linear,p.point)<-1e-8:planeValue(linear,p.point)>1e-8).length);
 const rotate=(value:number)=>change(old=>{const norm=Math.hypot(old.model.linear[0],old.model.linear[1])||1;return {...old,model:{...old.model,linear:[Math.cos(value*Math.PI/180)*norm,Math.sin(value*Math.PI/180)*norm,0]}};},true);
 const handleLine=(p:Point)=>{const x=coordinate(p[0]),y=coordinate(p[1]);if(Math.hypot(x,y)>.1)rotate(Math.atan2(x,-y)*180/Math.PI);};
 function reset(){change(()=>clone(entry.current??initialize()),false);setCount(0);setScanning(false);setFolded(false);setSample(0);setHeroSyncedAngle(null);}
 return <div ref={root} className={s.activity} data-geometry-activity={kind} data-relu-folded={kind==='relu'?String(folded):undefined}><ActivityHeader title={titles[kind]} reset={reset}/>
  {kind==='line'&&<>
   <div className={`${s.pair} ${s.line}`}>
    <PointField model={state.model} input={state.input} data={data} onPick={pick} unoriented onLine={handleLine}/>
    <div className={s.readout}>
     <Slider label="旋转角度" controlLabel="绕中心旋转" value={angle} limit={180} step={15} unit="°" onChange={rotate}/>
     <p className={s.result} role="status">分组进度 <b>{sideCount}/{data.length}</b></p>
    </div>
   </div>
   <p className={s.local}>{heroSyncedAngle!==null?`已带入你在首页完成的分类角度（θ = ${heroSyncedAngle}°），可直接继续看第 02 节，或按“复位本节”重新尝试。`:'各节参数独立，复位只恢复本节的初始设置。'}</p>
  </>}
  {kind==='sides'&&<div className={s.pair}><PointField model={state.model} input={state.input} data={data} onPick={pick} sides selected={false}/><div className={s.readout}><p><span className={s.one}>+ → 类别 1</span><br/><span className={s.zero}>− → 类别 0</span></p><button className={s.primary} onClick={()=>change(old=>({...old,model:{...old.model,linear:old.model.linear.map(v=>-v) as [number,number,number]}}))}>翻转正负两侧</button><p>分对 <b>{score.correct}/{score.total}</b></p><small>边界没动，两边的答案反过来了。</small></div></div>}
  {kind==='score'&&<>{coords}<div className={s.pair}><PointField model={state.model} input={state.input} data={data} onPick={pick} sides/><div className={s.readout}><p>当前点 ({shownPoint(state.input)})</p><p>s = {fmt(linear[0])}x₁ {linear[1]<0?'−':'+'} {fmt(Math.abs(linear[1]))}x₂</p><strong>s = {fmt(t.s)}</strong><p className={t.label?s.one:s.zero}>{t.s===0?'边界上 · 按约定归为 1':t.s>0?'正 → 类别 1':'负 → 类别 0'}</p><small>中心 (0, 0) 的分数始终是 0。<br/>@ 一次只移动一格。</small></div></div></>}
  {kind==='plane'&&<><div className={s.figureToolbar}>{coords}<button className={s.primary} onClick={()=>{initialize();if(count===81)setCount(0);setScanning(v=>!v);}}>{scanning?'暂停扫描':count===81?'重新扫描':'逐点抬高'}</button><span>{count}/81</span></div><div className={s.pair}><div><PointField model={state.model} input={state.input} data={data} onPick={pick} sides/><small>输入位置 (x₁, x₂)</small></div><div><ScoreSurface model={state.model} input={state.input} onPick={pick} count={count}/><small>对应的高度 (x₁, x₂, s)</small></div></div><p className={s.local}>({shownPoint(state.input)}) → ({shownPoint(state.input)}, {fmt(t.s)})</p></>}
  {kind==='probability'&&<>{coords}<div className={s.probability}><p>当前点 ({shownPoint(state.input)}) · s = <b>{fmt(t.s)}</b></p><p className={s.quiet}>logits = [0, s]　Z = e⁰ + eˢ = {fmt(1+Math.exp(t.s))}</p><div className={s.probabilityColumns}>{[t.p0,t.p1].map((p,label)=><div key={label} className={label?s.one:s.zero}><span>类别 {label} · p{label} <b>{(p*100).toFixed(1)}%</b></span><p>{label?'eˢ':'1'} / Z = {fmt(p)}</p><pre>[{'#'.repeat(Math.round(p*18))}{'.'.repeat(18-Math.round(p*18))}]</pre></div>)}</div><div className={s.finalClass}><span className={t.label?s.one:s.zero}>类别 {t.label}</span><small>取较大的概率 · 总和为 1</small></div></div></>}
  {kind==='loss'&&<><div className={s.figureToolbar}><label>观察已知点 <select aria-label="观察损失样本" value={sample} onChange={event=>{const next=Number(event.target.value);setSample(next);change(old=>({...old,input:learningSamples(old)[next].point}));}}>{training.map((p,i)=><option key={i} value={i}>{i+1} · 类别 {p.label}</option>)}</select></label></div><div className={s.pair}><PointField model={state.model} input={point.point} data={training} sides onPick={p=>{let nearest=0;training.forEach((item,i)=>{if(Math.hypot(item.point[0]-p[0],item.point[1]-p[1])<Math.hypot(training[nearest].point[0]-p[0],training[nearest].point[1]-p[1]))nearest=i;});setSample(nearest);change(old=>({...old,input:learningSamples(old)[nearest].point}));}}/><div className={s.readout}><p>真实类别 <b className={point.label?s.one:s.zero}>{point.label}</b> · 预测 <b className={single.label?s.one:s.zero}>{single.label}</b></p><p>给真实类别的概率 {fmt(point.label?single.p1:single.p0)}</p><strong>L = {fmt(loss(single.s,point.label))}</strong><p>−log({fmt(point.label?single.p1:single.p0)})</p><small>全部 {training.length} 个点的平均损失 {fmt(evaluate(state.model,training).loss)}</small></div></div></>}
  {kind==='relu'&&<><div className={s.figureToolbar}>{coords}<button className={s.primary} onClick={()=>{setFolded(v=>!v);notifyInteraction();}}>{folded?'还原负半边':'把负半边压到 0'}</button></div><div className={s.pair}><div className={s.activation}><ReluCharacters a={t.a} active={folded}/><p role="status">a = {fmt(t.a)} → h = {fmt(folded?t.h:t.a)}</p></div><ScoreSurface model={{...state.model,linear:state.model.hinge,gain:0}} input={state.input} onPick={pick} hidden={folded} neutral axisLabel={folded?'h':'a'}/></div><p className={s.local}>这里取 a = x₁ + x₂。选一个 x₁+x₂＜0 的点，观察负值怎样变成 0。</p></>}
 </div>;
}
