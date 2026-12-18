"use client";
import {lazy,Suspense,useEffect,useRef,useState} from 'react';
import {usePathname} from 'next/navigation';
import {BRAND_LOGO} from '../../lib/site';
import {
  LEARNING_PROGRESS_EVENT,
  getResumeTarget,
  readLearningState,
  recordModuleVisit,
  type LearningRoute,
  type LearningState,
} from '../../lib/ai-handoff';
import IntentLink from './IntentLink';
import s from './UnifiedNav.module.css';

const QuickJumpModal=lazy(()=>import('./QuickJumpModal'));

const links=[
 ['/learn','学习'],
 ['/play/rocket','实验'],
 ['/ai','SNN AI'],
 ['/news','资讯'],
];

const labs=[
 ['/learn/neural-networks','01 神经网络基础'],
 ['/play/rocket','02 回收挑战'],
 ['/play/rocket/explain','03 怎样推理'],
 ['/play/rocket/train','04 怎样学习'],
];

export function Nav(){
 const path=(usePathname()||'/').replace(/\/$/,'')||'/';
 const lab=path.startsWith('/learn/neural-networks')||path.startsWith('/play/rocket');
 const shell=useRef<HTMLElement>(null),menu=useRef<HTMLDetailsElement>(null),labBarRef=useRef<HTMLDivElement>(null),userScrolledLabRef=useRef(false),lastLabPathRef=useRef(path);
 const [learningState,setLearningState]=useState<LearningState|null>(null);
 const [quickOpen,setQuickOpen]=useState(false);

 const closeMenu=()=>{if(menu.current)menu.current.open=false;};

 useEffect(()=>{
  if(typeof window.matchMedia!=='function')return;
  const media=window.matchMedia('(prefers-color-scheme: dark)');
  const syncTheme=()=>{
   const next=media.matches?'dark':'light';
   if(document.documentElement.dataset.theme!==next){
    document.documentElement.dataset.theme=next;
    window.dispatchEvent(new Event('snn-theme-change'));
   }
  };
  syncTheme();
  media.addEventListener('change',syncTheme);
  return()=>media.removeEventListener('change',syncTheme);
 },[]);

 useEffect(()=>{
  // eslint-disable-next-line react-hooks/set-state-in-effect -- sync learning state with localStorage on route change
  setLearningState(recordModuleVisit(path));
  const sync=()=>setLearningState(readLearningState());
  window.addEventListener(LEARNING_PROGRESS_EVENT,sync);
  window.addEventListener('storage',sync);
  return()=>{
   window.removeEventListener(LEARNING_PROGRESS_EVENT,sync);
   window.removeEventListener('storage',sync);
  };
 },[path]);

 useEffect(()=>{
  if(lastLabPathRef.current!==path){
   lastLabPathRef.current=path;
   userScrolledLabRef.current=false;
  }
  if(!lab)return;
  const container=labBarRef.current;
  if(!container)return;
  let cancelled=false;
  const revealActiveStep=()=>{
   if(cancelled||userScrolledLabRef.current||container.scrollWidth<=container.clientWidth)return;
   const active=container.querySelector<HTMLElement>('nav a[aria-current="page"]');
   if(!active)return;
   const containerRect=container.getBoundingClientRect();
   const activeRect=active.getBoundingClientRect();
   const pad=12;
   const maxScroll=Math.max(0,container.scrollWidth-container.clientWidth);
   if(activeRect.left<containerRect.left+pad){
    container.scrollLeft=Math.max(0,container.scrollLeft-(containerRect.left+pad-activeRect.left));
   }else if(activeRect.right>containerRect.right-pad){
    container.scrollLeft=Math.min(maxScroll,container.scrollLeft+(activeRect.right-(containerRect.right-pad)));
   }
  };
  const observer=typeof ResizeObserver==='undefined'?null:new ResizeObserver(revealActiveStep);
  observer?.observe(container);
  const navEl=container.querySelector('nav');
  if(navEl)observer?.observe(navEl);
  const activeEl=container.querySelector<HTMLElement>('nav a[aria-current="page"]');
  if(activeEl)observer?.observe(activeEl);
  const cancelReveal=()=>{cancelled=true;userScrolledLabRef.current=true;observer?.disconnect();};
  container.addEventListener('pointerdown',cancelReveal,{passive:true,once:true});
  container.addEventListener('touchstart',cancelReveal,{passive:true,once:true});
  container.addEventListener('wheel',cancelReveal,{passive:true,once:true});
  revealActiveStep();
  const rafId=requestAnimationFrame(revealActiveStep);
  void document.fonts?.ready?.then(revealActiveStep);
  return()=>{
   cancelled=true;
   cancelAnimationFrame(rafId);
   observer?.disconnect();
   container.removeEventListener('pointerdown',cancelReveal);
   container.removeEventListener('touchstart',cancelReveal);
   container.removeEventListener('wheel',cancelReveal);
  };
 },[lab,path,learningState]);

 useEffect(()=>{
  const outside=(e:PointerEvent)=>{if(menu.current?.open && e.target instanceof Node && !shell.current?.contains(e.target))closeMenu();};
  const escape=(e:KeyboardEvent)=>{
   if(e.key==='Escape'){
    if(quickOpen)return;
    if(menu.current?.open){closeMenu();menu.current.querySelector('summary')?.focus();}
   }
  };
  const restored=(e:PageTransitionEvent)=>{if(e.persisted)closeMenu();};
  document.addEventListener('pointerdown',outside);
  document.addEventListener('keydown',escape);
  window.addEventListener('pageshow',restored);
  return()=>{document.removeEventListener('pointerdown',outside);document.removeEventListener('keydown',escape);window.removeEventListener('pageshow',restored);};
 },[quickOpen]);

 useEffect(()=>{
  const onKeyDown=(event:KeyboardEvent)=>{
   const target=event.target as HTMLElement|null;
   const inEditable=Boolean(target&&(target.tagName==='INPUT'||target.tagName==='TEXTAREA'||target.tagName==='SELECT'||target.isContentEditable));
   if((event.metaKey||event.ctrlKey)&&event.key.toLowerCase()==='k'){
    event.preventDefault();
    closeMenu();
    setQuickOpen((prev)=>!prev);
    return;
   }
   if(!inEditable&&event.key==='/'){
    event.preventDefault();
    closeMenu();
    setQuickOpen(true);
   }
  };
  window.addEventListener('keydown',onKeyDown);
  return()=>window.removeEventListener('keydown',onKeyDown);
 },[]);

 if(path.startsWith('/design/calibrated-sheet'))return null;

 const resume=learningState?getResumeTarget(learningState):null;
 const isMember=Boolean(resume);
 const latestLab=resume?resume.href:'/learn/neural-networks';
 const contextLabel=resume?resume.navLabel:'开始学习';
 const isMainLinkActive=(href:string)=>href==='/learn'
  ?path==='/learn'||path.startsWith('/learn/')
  :href==='/play/rocket'
   ?path.startsWith('/play/rocket')
   :path===href;
 const hasActiveMainLink=links.some(([href])=>isMainLinkActive(href));

 return <header ref={shell} className={s.shell} data-site-shell data-lab={lab}>
  <div className={s.bar}>
   <IntentLink className={s.brand} href="/" aria-label="SNN 首页">
    <img src={BRAND_LOGO.src} alt="" width="32" height="32"/>
    <span><b>SNN</b><small>AI Learning &amp; Lab</small></span>
   </IntentLink>

   <details className={s.mobileMenu} ref={menu} suppressHydrationWarning>
    <summary className={s.toggle} aria-controls="site-navigation"><span className={s.whenClosed}>导航</span><span className={s.whenOpen}>关闭</span></summary>
   </details>

   <nav id="site-navigation" aria-label="主导航" className={s.links}>
    {links.map(([href,label])=>{
     const active=isMainLinkActive(href);
     return <IntentLink href={href} key={href} aria-current={active?'page':undefined} onClick={closeMenu}>{label}</IntentLink>;
    })}
    <IntentLink href={latestLab} className={s.mobileExtra} aria-current={!hasActiveMainLink&&path===latestLab.split('#')[0]?'page':undefined} onClick={closeMenu}>{contextLabel}</IntentLink>
   </nav>

   <div className={s.rightGroup}>
    <button type="button" className={s.quickBtn} onClick={()=>{closeMenu();setQuickOpen(true);}} aria-label="快速跳转">
     <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>
     <span>搜索</span>
     <span className={s.quickKbd}>⌘K</span>
    </button>

    <IntentLink href={latestLab} className={s.contextPill} data-context-pill data-member={isMember?'true':'false'}>
     {isMember&&<span className={s.contextDot} data-status={resume?.status} aria-hidden="true"/>}
     <span>{contextLabel}</span>
    </IntentLink>
   </div>
  </div>

  {lab&&(()=>{
   const normalizedLabPath=path.startsWith('/learn/neural-networks')?'/learn/neural-networks':path;
   const stepIndex=labs.findIndex(([href])=>href===normalizedLabPath);
   const nextStep=stepIndex>=0&&stepIndex<labs.length-1?labs[stepIndex+1]:null;
   return <div ref={labBarRef} className={s.labBar}>
    <IntentLink href="/learn" className={s.labLabel}>学习中心 · {stepIndex>=0?`0${stepIndex+1}/0${labs.length}`:'路径'}</IntentLink>
    <nav aria-label="学习实验导航">
     {labs.map(([href,label])=>{
      const modStatus=learningState?.modules[href as LearningRoute]?.status;
      return <IntentLink key={href} href={href} data-visited={modStatus?'true':undefined} data-progress={modStatus} aria-current={normalizedLabPath===href?'page':undefined}>{label}</IntentLink>;
     })}
    </nav>
    {nextStep&&<IntentLink href={nextStep[0]} className={s.labNext}>下一步：{nextStep[1].slice(3)} →</IntentLink>}
   </div>;
  })()}

  {quickOpen&&<Suspense fallback={null}><QuickJumpModal onClose={()=>setQuickOpen(false)}/></Suspense>}
 </header>;
}
