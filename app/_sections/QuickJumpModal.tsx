"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import s from './QuickJumpModal.module.css';

const QUICK_JUMP_ITEMS = [
  { group: '学习体系', title: '学习中心 · 课程与实验完整路径', href: '/learn', meta: '/learn' },
  { group: '交互课程', title: '01 神经网络基础（15 节交互长文）', href: '/learn/neural-networks', meta: '/learn/neural-networks' },
  { group: '交互课程', title: '第 06 课 · 为什么只靠旋转不够：引入偏置 b', href: '/learn/neural-networks#center-limit', meta: '#center-limit' },
  { group: '交互课程', title: '第 13 课 · ReLU 与非线性折叠空间', href: '/learn/neural-networks#nonlinear-space', meta: '#nonlinear-space' },
  { group: '交互实验', title: '02 火箭回收 · 连续油门控制挑战 Energy PPO', href: '/play/rocket', meta: '/play/rocket' },
  { group: '交互实验', title: '03 火箭推理 · 128 神经元实时计算拆解', href: '/play/rocket/explain', meta: '/play/rocket/explain' },
  { group: '交互实验', title: '04 火箭训练 · PPO 50 轮梯度与权重更新', href: '/play/rocket/train', meta: '/play/rocket/train' },
  { group: 'AI 导师与工作台', title: 'SNN AI · 学习问答与文件工作区', href: '/ai', meta: '/ai' },
  { group: '科技资讯', title: '科技资讯 · AI / 机器人 / 芯片 / 开发工具', href: '/news', meta: '/news' },
  { group: '关于 SNN 与社团', title: '社团招新与线上入社笔试', href: '/join/interview', meta: '/join/interview' },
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
          <span className={s.prompt} aria-hidden="true">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="11" cy="11" r="7" />
              <path d="m20 20-3.5-3.5" />
            </svg>
          </span>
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
            placeholder="输入实验、课程、资讯或 AI..."
          />
          <button type="button" className={s.esc} onClick={closeAndRestoreFocus}>
            取消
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
