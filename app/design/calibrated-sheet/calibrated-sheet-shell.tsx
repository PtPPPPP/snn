"use client";

import { useState } from 'react';
import CalibratedNav, { type PrototypeView, type VisitorMode } from './calibrated-nav';
import HeroPoster from './hero-poster';
import LiveWorksSections, { CalibratedFooter } from './live-works-sections';
import InnerLessonPreview from './inner-lesson-preview';
import s from './calibrated-sheet.module.css';

export default function CalibratedSheetShell() {
  const [view, setView] = useState<PrototypeView>('home');
  const [visitorMode, setVisitorMode] = useState<VisitorMode>('new');

  return (
    <div className={s.page} id="top">
      <CalibratedNav
        view={view}
        onViewChange={setView}
        visitorMode={visitorMode}
        onVisitorModeChange={setVisitorMode}
      />
      {view === 'home' ? (
        <>
          <main>
            <HeroPoster />
            <LiveWorksSections includeFooter={false} />
          </main>
          <CalibratedFooter footerSubtitle="SMART NEURAL NETWORK / 坐标实验台原型" />
        </>
      ) : (
        <InnerLessonPreview onBackHome={() => setView('home')} />
      )}
    </div>
  );
}
