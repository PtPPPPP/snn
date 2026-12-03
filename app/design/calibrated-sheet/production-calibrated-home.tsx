"use client";

import HeroPoster from './hero-poster';
import LiveWorksSections from './live-works-sections';
import s from './calibrated-sheet.module.css';

export default function ProductionCalibratedHome() {
  return (
    <div className={s.page} id="top">
      <HeroPoster />
      <LiveWorksSections />
    </div>
  );
}
