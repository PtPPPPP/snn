"use client";

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import IntentLink from '../../_sections/IntentLink';
import { projects } from '../../_sections/data';
import { readVisitedLabs } from '../../../lib/ai-handoff';
import { BRAND_LOGO } from '../../../lib/site';
import p from './prototype-only.module.css';
import s from './calibrated-sheet.module.css';

export type PrototypeView = 'home' | 'inner';
export type VisitorMode = 'new' | 'member';

const LAB_LABELS: Record<string, string> = {
  '/learn/neural-networks': '01 神经网络笔记',
  '/play/rocket': '02 火箭回收挑战',
  '/play/rocket/explain': '03 火箭推理',
  '/play/rocket/train': '04 网络怎样学习',
};

const QUICK_JUMP_ITEMS = [
  { group: '核心实验', title: '神经网络学习笔记（15 节交互长文）', href: '/learn/neural-networks', meta: '/learn/neural-networks' },
  { group: '核心实验', title: '第 06 节 · 只绕中心转，不够了（本页内页示例）', action: 'inner' as const, meta: 'PROTOTYPE' },
  { group: '核心实验', title: '火箭回收 · 人机同场挑战', href: '/play/rocket', meta: '/play/rocket' },
  { group: '核心实验', title: '火箭推理 · Energy PPO 神经激活', href: '/play/rocket/explain', meta: '/play/rocket/explain' },
  { group: '核心实验', title: '火箭训练 · Actor-Critic 梯度更新', href: '/play/rocket/train', meta: '/play/rocket/train' },
  { group: '工作台与资讯', title: 'SNN AI · 对话与代码工作台', href: '/ai', meta: '/ai' },
  { group: '工作台与资讯', title: '科技资讯 · AI / 机器人 / 芯片速览', href: '/news', meta: '/news' },
  { group: '社团与招新', title: '参加 SNN 入社笔试', href: '/join/interview', meta: '/join/interview' },
  ...projects.map((p) => ({
    group: '学生共创仓库',
    title: `${p.index} · ${p.title}`,
    href: p.href,
    meta: 'GitHub ↗',
    external: true,
  })),
];

function subscribeTheme(onStoreChange: () => void) {
  window.addEventListener('snn-theme-change', onStoreChange);
  window.addEventListener('storage', onStoreChange);
  return () => {
    window.removeEventListener('snn-theme-change', onStoreChange);
    window.removeEventListener('storage', onStoreChange);
  };
}

function getThemeSnapshot() {
  try {
    const saved = localStorage.getItem('snn-theme');
    if (saved === 'dark' || saved === 'light') return saved === 'dark';
  } catch {
    /* ignore */
  }
  return typeof document !== 'undefined' && document.documentElement.dataset.theme === 'dark';
}

export default function CalibratedNav({
  view,
  onViewChange,
  visitorMode,
  onVisitorModeChange,
}: {
  view: PrototypeView;
  onViewChange: (next: PrototypeView) => void;
  visitorMode: VisitorMode;
  onVisitorModeChange: (next: VisitorMode) => void;
}) {
  const dark = useSyncExternalStore(subscribeTheme, getThemeSnapshot, () => false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [quickOpen, setQuickOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [activeIdx, setActiveIdx] = useState(0);
  const [visitedLabs, setVisitedLabs] = useState<string[]>([]);
  const searchInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  }, [dark]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- hydration-safe read of localStorage visited labs
    setVisitedLabs(readVisitedLabs());
  }, []);

  const openQuickJump = () => {
    setQuery('');
    setActiveIdx(0);
    setQuickOpen(true);
  };

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const inEditable =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable);

      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        if (quickOpen) {
          setQuickOpen(false);
        } else {
          openQuickJump();
        }
        return;
      }
      if (!inEditable && event.key === '/') {
        event.preventDefault();
        openQuickJump();
        return;
      }
      if (event.key === 'Escape' && quickOpen) {
        setQuickOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [quickOpen]);

  useEffect(() => {
    if (quickOpen) {
      requestAnimationFrame(() => searchInputRef.current?.focus());
    }
  }, [quickOpen]);

  const toggleTheme = () => {
    const next = dark ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    try {
      localStorage.setItem('snn-theme', next);
    } catch {
      /* ignore */
    }
    window.dispatchEvent(new Event('snn-theme-change'));
  };

  const latestLab = visitedLabs.length > 0 ? visitedLabs[visitedLabs.length - 1] : '/play/rocket/explain';
  const latestLabLabel = LAB_LABELS[latestLab] ?? '03 火箭推理';

  const filteredItems = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return QUICK_JUMP_ITEMS;
    return QUICK_JUMP_ITEMS.filter(
      (item) =>
        item.title.toLowerCase().includes(q) ||
        item.group.toLowerCase().includes(q) ||
        item.meta.toLowerCase().includes(q),
    );
  }, [query]);

  const runItem = (item: (typeof QUICK_JUMP_ITEMS)[number]) => {
    setQuickOpen(false);
    setDrawerOpen(false);
    if ('action' in item && item.action === 'inner') {
      onViewChange('inner');
      return;
    }
    if ('external' in item && item.external) {
      window.open(item.href, '_blank', 'noopener,noreferrer');
      return;
    }
    if (item.href) {
      window.location.assign(item.href);
    }
  };

  const contextHref = visitorMode === 'member' ? latestLab : '/join/interview';
  const contextText = visitorMode === 'member' ? `继续：${latestLabLabel} ↗` : '参加入社笔试 ↗';

  return (
    <header className={p.navShell}>
      <div className={p.navBar}>
        <IntentLink
          href="/design/calibrated-sheet"
          className={p.brand}
          onClick={(event) => {
            if (view !== 'home') {
              event.preventDefault();
              onViewChange('home');
            }
          }}
        >
          <img src={BRAND_LOGO.src} alt="" width={28} height={28} />
          <span className={p.brandText}>
            <span>SNN</span>
            <span className={p.brandTag}>CAL.01</span>
          </span>
        </IntentLink>

        <nav className={p.navLinks} aria-label="主导航">
          <IntentLink href="/learn/neural-networks" aria-current={view === 'inner' ? 'page' : undefined}>
            学习
          </IntentLink>
          <IntentLink href="/play/rocket">实验</IntentLink>
          <IntentLink href="/ai">工作台</IntentLink>
          <a
            href="#projects"
            onClick={(event) => {
              if (view !== 'home') {
                event.preventDefault();
                onViewChange('home');
                requestAnimationFrame(() => {
                  document.getElementById('projects')?.scrollIntoView({ behavior: 'smooth' });
                });
              }
            }}
          >
            社团
          </a>
        </nav>

        <div className={p.navRight}>
          <button
            type="button"
            className={p.quickBtn}
            onClick={openQuickJump}
            aria-label="快速跳转到实验、课程或仓库"
          >
            <span>跳转</span>
            <span className={p.quickKbd}>/ · ⌘K</span>
          </button>

          <IntentLink
            href={contextHref}
            className={p.contextPill}
            data-mode={visitorMode}
          >
            {visitorMode === 'member' && <span className={p.contextDot} aria-hidden="true" />}
            <span>{contextText}</span>
          </IntentLink>

          <button
            type="button"
            className={p.themeBtn}
            onClick={toggleTheme}
            aria-pressed={dark}
            aria-label={dark ? '切换为浅色冷纸面' : '切换为深色炭黑示波台'}
            title={dark ? '切换为浅色冷纸面' : '切换为深色炭黑示波台'}
          >
            {dark ? (
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
                <circle cx="12" cy="12" r="4.5" />
                <path d="M12 2v2.5M12 19.5V22M4.93 4.93l1.77 1.77M17.3 17.3l1.77 1.77M2 12h2.5M19.5 12H22M4.93 19.07l1.77-1.77M17.3 6.7l1.77-1.77" />
              </svg>
            ) : (
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
                <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
              </svg>
            )}
          </button>

          <button
            type="button"
            className={p.mobileMenuBtn}
            aria-expanded={drawerOpen}
            onClick={() => setDrawerOpen((prev) => !prev)}
          >
            {drawerOpen ? '[ 关闭 ]' : '[ 菜单 ]'}
          </button>
        </div>
      </div>

      {/* Mobile collapsible menu */}
      <div className={p.mobileDrawer} data-open={drawerOpen ? 'true' : 'false'}>
        <div className={p.mobileDrawerLinks}>
          <IntentLink href="/learn/neural-networks">学习 · 神经网络</IntentLink>
          <IntentLink href="/play/rocket">实验 · 火箭回收</IntentLink>
          <IntentLink href="/ai">工作台 · SNN AI</IntentLink>
          <IntentLink href="/news">资讯 · 科技动态</IntentLink>
        </div>
        <IntentLink
          href={contextHref}
          className={s.btnPrimary}
          style={{ justifyContent: 'space-between' }}
        >
          <span>{contextText}</span>
          <span className={s.mono}>{visitorMode === 'member' ? '成员直达' : '新生入口'}</span>
        </IntentLink>
      </div>

      {/* Prototype Inspection Strip */}
      <div className={p.protoBar} aria-label="原型检视控制条">
        <div className={p.protoInner}>
          <div className={p.protoGroup}>
            <span className={p.protoLabel}>PROTOTYPE /</span>
            <div className={p.segGroup} role="group" aria-label="切换视图">
              <button
                type="button"
                className={p.segBtn}
                aria-pressed={view === 'home'}
                onClick={() => onViewChange('home')}
              >
                首页 · 实时计算首屏
              </button>
              <button
                type="button"
                className={p.segBtn}
                aria-pressed={view === 'inner'}
                onClick={() => onViewChange('inner')}
              >
                内页 · 第 06 节笔记
              </button>
            </div>
          </div>

          <div className={p.protoGroup}>
            <span className={p.protoLabel}>访客状态模拟</span>
            <div className={p.segGroup} role="group" aria-label="模拟访客身份">
              <button
                type="button"
                className={p.segBtn}
                aria-pressed={visitorMode === 'new'}
                onClick={() => onVisitorModeChange('new')}
              >
                首访新生
              </button>
              <button
                type="button"
                className={p.segBtn}
                aria-pressed={visitorMode === 'member'}
                onClick={() => onVisitorModeChange('member')}
              >
                回访成员
              </button>
            </div>
            <IntentLink href="/" className={p.backProd}>
              返回现线上首页 ↗
            </IntentLink>
          </div>
        </div>
      </div>

      {/* Quick Jump Modal */}
      {quickOpen && (
        <div
          className={p.modalBackdrop}
          role="dialog"
          aria-modal="true"
          aria-label="SNN 快速跳转"
          onClick={(event) => {
            if (event.target === event.currentTarget) setQuickOpen(false);
          }}
        >
          <div className={p.modalPanel}>
            <div className={p.modalSearchRow}>
              <span className={s.mono} style={{ fontSize: 12, color: 'var(--sheet-muted)' }}>
                &gt;_
              </span>
              <input
                ref={searchInputRef}
                type="text"
                className={p.modalInput}
                value={query}
                onChange={(event) => {
                  setQuery(event.target.value);
                  setActiveIdx(0);
                }}
                onKeyDown={(event) => {
                  if (event.key === 'ArrowDown') {
                    event.preventDefault();
                    setActiveIdx((idx) => Math.min(filteredItems.length - 1, idx + 1));
                  } else if (event.key === 'ArrowUp') {
                    event.preventDefault();
                    setActiveIdx((idx) => Math.max(0, idx - 1));
                  } else if (event.key === 'Enter' && filteredItems[activeIdx]) {
                    event.preventDefault();
                    runItem(filteredItems[activeIdx]);
                  }
                }}
                placeholder="输入实验、课程章节、AI 或项目名..."
              />
              <button
                type="button"
                className={s.tactileBtn}
                style={{ minHeight: 32 }}
                onClick={() => setQuickOpen(false)}
              >
                ESC
              </button>
            </div>

            <div className={p.modalList}>
              {filteredItems.length === 0 ? (
                <p style={{ padding: '16px 12px', margin: 0, fontSize: 13, color: 'var(--sheet-muted)' }}>
                  没有匹配的目的地。
                </p>
              ) : (
                filteredItems.map((item, index) => (
                  <button
                    key={item.title}
                    type="button"
                    className={p.modalItem}
                    data-active={index === activeIdx ? 'true' : 'false'}
                    onMouseEnter={() => setActiveIdx(index)}
                    onClick={() => runItem(item)}
                  >
                    <span>
                      <small className={s.mono} style={{ color: 'var(--sheet-muted)', marginRight: 8 }}>
                        {item.group}
                      </small>
                      {item.title}
                    </span>
                    <span className={p.modalMeta}>{item.meta}</span>
                  </button>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </header>
  );
}
