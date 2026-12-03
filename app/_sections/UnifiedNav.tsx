"use client";
import {lazy,Suspense,useEffect,useRef,useState,useSyncExternalStore} from 'react';
import {usePathname} from 'next/navigation';
import {BRAND_LOGO} from '../../lib/site';
import {markLabVisited} from '../../lib/ai-handoff';
import IntentLink from './IntentLink';
import s from './UnifiedNav.module.css';

const QuickJumpModal=lazy(()=>import('./QuickJumpModal'));

const links=[
 ['/learn/neural-networks','学习'],
 ['/play/rocket','实验'],
 ['/ai','工作台'],
 ['/#projects','项目'],
];

const labs=[
 ['/learn/neural-networks','01 神经网络基础'],
 ['/play/rocket','02 回收挑战'],
 ['/play/rocket/explain','03 怎样推理'],
 ['/play/rocket/train','04 怎样学习'],
];

const LAB_RESUME_LABELS:Record<string,string>={
 '/learn/neural-networks':'01 神经网络笔记',
 '/play/rocket':'02 火箭回收',
 '/play/rocket/explain':'03 火箭推理',
 '/play/rocket/train':'04 网络训练',
};

function subscribeTheme(onStoreChange:()=>void){
 window.addEventListener('snn-theme-change',onStoreChange);
 window.addEventListener('storage',onStoreChange);
 return()=>{
  window.removeEventListener('snn-theme-change',onStoreChange);
  window.removeEventListener('storage',onStoreChange);
 };
}

function getThemeSnapshot(){
 try{
  const saved=localStorage.getItem('snn-theme');
  if(saved==='dark'||saved==='light')return saved==='dark';
 }catch{/* ignore */}
 return document.documentElement.dataset.theme==='dark';
}

export function Nav(){
 const path=(usePathname()||'/').replace(/\/$/,'')||'/';
 const lab=path.startsWith('/learn/neural-networks')||path.startsWith('/play/rocket');
 const shell=useRef<HTMLElement>(null),menu=useRef<HTMLDetailsElement>(null);
 const dark=useSyncExternalStore(subscribeTheme,getThemeSnapshot,()=>false);
 const [visitedLabs,setVisitedLabs]=useState<string[]>([]);
 const [hash,setHash]=useState('');
 const [quickOpen,setQuickOpen]=useState(false);

 const closeMenu=()=>{if(menu.current)menu.current.open=false;};

 useEffect(()=>{
  document.documentElement.dataset.theme=dark?'dark':'light';
 },[dark]);

 useEffect(()=>{
  const syncHash=()=>setHash(window.location.hash||'');
  syncHash();
  window.addEventListener('hashchange',syncHash);
  window.addEventListener('popstate',syncHash);
  return()=>{
   window.removeEventListener('hashchange',syncHash);
   window.removeEventListener('popstate',syncHash);
  };
 },[path]);

 useEffect(()=>{
  // eslint-disable-next-line react-hooks/set-state-in-effect -- sync visited labs with localStorage on route change
  setVisitedLabs(markLabVisited(path));
 },[path]);

 const toggleTheme=()=>{
  const next=dark?'light':'dark';
  document.documentElement.dataset.theme=next;
  try{localStorage.setItem('snn-theme',next);}catch{/* ignore */}
  window.dispatchEvent(new Event('snn-theme-change'));
 };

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

 const isMember=visitedLabs.length>0;
 const latestLab=isMember?visitedLabs[visitedLabs.length-1]:'/join/interview';
 const contextLabel=isMember?`继续：${LAB_RESUME_LABELS[latestLab]??'实验'} ↗`:'参加入社笔试 ↗';

 return <header ref={shell} className={s.shell} data-site-shell data-lab={lab}>
  <div className={s.bar}>
   <IntentLink className={s.brand} href="/" aria-label="SNN 首页" onClick={()=>setHash('')}>
    <img src={BRAND_LOGO.src} alt="" width="32" height="32"/>
    <span><b>SNN</b><small>SMART NEURAL NETWORK</small></span>
   </IntentLink>

   <details className={s.mobileMenu} ref={menu} suppressHydrationWarning>
    <summary className={s.toggle} aria-controls="site-navigation"><span className={s.whenClosed}>[ 导航 ]</span><span className={s.whenOpen}>[ 关闭 ]</span></summary>
   </details>

   <nav id="site-navigation" aria-label="主导航" className={s.links}>
    {links.map(([href,label])=>{
     const isProjectsAnchor=href==='\/#projects';
     const active=href==='/learn/neural-networks'
      ?path.startsWith('/learn/')
      :href==='/play/rocket'
       ?path.startsWith('/play/rocket')
       :isProjectsAnchor
        ?(path==='/'&&hash==='#projects')
        :path===href;
     const currentVal=active?(isProjectsAnchor?'location':'page'):undefined;
     return <IntentLink href={href} key={href} aria-current={currentVal} onClick={()=>{closeMenu();if(isProjectsAnchor)setHash('#projects');else if(!href.includes('#'))setHash('');}}>{label}</IntentLink>;
    })}
    <IntentLink href="/news" className={s.mobileExtra} aria-current={path==='/news'?'page':undefined} onClick={()=>{closeMenu();setHash('');}}>资讯</IntentLink>
    <IntentLink href={latestLab} className={s.mobileExtra} aria-current={path===latestLab?'page':undefined} onClick={()=>{closeMenu();setHash('');}}>{contextLabel}</IntentLink>
   </nav>

   <div className={s.rightGroup}>
    <button type="button" className={s.quickBtn} onClick={()=>{closeMenu();setQuickOpen(true);}} aria-label="快速跳转">
     <span>跳转</span>
     <span className={s.quickKbd}>/ · ⌘K</span>
    </button>

    <IntentLink href={latestLab} className={s.contextPill} data-context-pill data-member={isMember?'true':'false'}>
     {isMember&&<span className={s.contextDot} aria-hidden="true"/>}
     <span>{contextLabel}</span>
    </IntentLink>

    <button type="button" className={s.themeToggle} onClick={toggleTheme} aria-pressed={dark} aria-label={dark?'切换为浅色模式':'切换为黑夜模式'} title={dark?'切换为浅色模式':'切换为黑夜模式'}>
     {dark ? (
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4.5"/><path d="M12 2v2.5M12 19.5V22M4.93 4.93l1.77 1.77M17.3 17.3l1.77 1.77M2 12h2.5M19.5 12H22M4.93 19.07l1.77-1.77M17.3 6.7l1.77-1.77"/></svg>
     ) : (
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>
     )}
    </button>
   </div>
  </div>

  {lab&&(()=>{
   const normalizedLabPath=path.startsWith('/learn/neural-networks')?'/learn/neural-networks':path;
   const stepIndex=labs.findIndex(([href])=>href===normalizedLabPath);
   const nextStep=stepIndex>=0&&stepIndex<labs.length-1?labs[stepIndex+1]:null;
   return <div className={s.labBar}>
    <span className={s.labLabel}>学习路径 {stepIndex>=0?`0${stepIndex+1}/0${labs.length}`:'01–04'}</span>
    <nav aria-label="学习实验导航">
     {labs.map(([href,label])=><IntentLink key={href} href={href} data-visited={visitedLabs.includes(href)||undefined} aria-current={normalizedLabPath===href?'page':undefined}>{label}</IntentLink>)}
    </nav>
    {nextStep&&<IntentLink href={nextStep[0]} className={s.labNext}>下一步：{nextStep[1].slice(3)} →</IntentLink>}
   </div>;
  })()}

  {quickOpen&&<Suspense fallback={null}><QuickJumpModal onClose={()=>setQuickOpen(false)}/></Suspense>}
 </header>;
}
