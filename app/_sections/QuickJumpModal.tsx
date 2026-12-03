"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { projects } from './data';
import s from './QuickJumpModal.module.css';

const QUICK_JUMP_ITEMS = [
  { group: '核心实验', title: '神经网络学习笔记（15 节交互长文）', href: '/learn/neural-networks', meta: '/learn/neural-networks' },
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

function collectFocusable(container: HTMLElement): HTMLElement[] {
  return [...container.querySelectorAll<HTMLElement>('button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])')]
    .filter((el) => el.getClientRects().length > 0);
}

export default function QuickJumpModal({ onClose }: { onClose: () => void }) {
  const [query, setQuery] = useState('');
  const [activeIdx, setActiveIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  const closeAndRestoreFocus = useCallback(() => {
    const returnTarget = previousFocusRef.current;
    onClose();
    if (returnTarget && returnTarget.isConnected) {
      setTimeout(() => returnTarget.focus(), 0);
    }
  }, [onClose]);

  useEffect(() => {
    if (document.activeElement instanceof HTMLElement) {
      previousFocusRef.current = document.activeElement;
    }
    requestAnimationFrame(() => inputRef.current?.focus());
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        closeAndRestoreFocus();
        return;
      }
      if (event.key !== 'Tab' || !panelRef.current) return;
      const focusable = collectFocusable(panelRef.current);
      if (focusable.length === 0) {
        event.preventDefault();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      const inside = Boolean(active && panelRef.current.contains(active));
      if (event.shiftKey) {
        if (!inside || active === first) {
          event.preventDefault();
          last.focus();
        }
      } else if (!inside || active === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown, true);
    return () => document.removeEventListener('keydown', onKeyDown, true);
  }, [closeAndRestoreFocus]);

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
    onClose();
    if ('external' in item && item.external) {
      window.open(item.href, '_blank', 'noopener,noreferrer');
      return;
    }
    window.location.assign(item.href);
  };

  return (
    <div
      className={s.backdrop}
      role="dialog"
      aria-modal="true"
      aria-label="SNN 快速跳转"
      onClick={(event) => {
        if (event.target === event.currentTarget) closeAndRestoreFocus();
      }}
    >
      <div className={s.panel} ref={panelRef}>
        <div className={s.searchRow}>
          <span className={s.prompt}>&gt;_</span>
          <input
            ref={inputRef}
            type="text"
            className={s.input}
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
            placeholder="输入实验、课程、AI 或项目名..."
          />
          <button type="button" className={s.esc} onClick={closeAndRestoreFocus}>
            ESC
          </button>
        </div>
        <div className={s.list}>
          {filteredItems.length === 0 ? (
            <p className={s.empty}>没有匹配的目的地。</p>
          ) : (
            filteredItems.map((item, index) => (
              <button
                key={item.title}
                type="button"
                className={s.item}
                data-active={index === activeIdx ? 'true' : 'false'}
                onMouseEnter={() => setActiveIdx(index)}
                onClick={() => runItem(item)}
              >
                <span>
                  <small>{item.group}</small>
                  {item.title}
                </span>
                <span className={s.meta}>{item.meta}</span>
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
