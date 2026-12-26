import { observeElementRect, useVirtualizer } from "@tanstack/react-virtual";
import { registerFocusedEdit } from "../focusedEdit";
import {
  useCallback,
  useRef,
  useState,
  useId,
  useEffect,
  useMemo,
  type ReactNode,
  type MouseEvent,
  type KeyboardEvent,
} from "react";
export function VirtualList<T>({
  items,
  render,
  onSelect,
  onDoubleClick,
  onContextMenu,
  label,
  selected,
  tree,
  id,
  activeIndex,
  onActiveIndexChange,
  fitContent = false,
  onVisibleItemsChange,
  revealIndex,
  revealScroll = true,
  onRevealComplete,
  multiple = false,
  onSelectAll,
  itemKey,
}: {
  items: T[];
  render: (item: T, index: number) => ReactNode;
  onSelect: (item: T, event: MouseEvent | KeyboardEvent) => void;
  onDoubleClick?: (item: T, event: MouseEvent) => void;
  multiple?: boolean;
  onSelectAll?: () => void;
  onContextMenu?: (item: T, point: { x: number; y: number }) => void;
  label: string;
  selected?: (item: T) => boolean;
  id?: string;
  activeIndex?: number;
  onActiveIndexChange?: (index: number) => void;
  fitContent?: boolean;
  onVisibleItemsChange?: (items: T[]) => void;
  revealIndex?: number;
  revealScroll?: boolean;
  onRevealComplete?: () => void;
  itemKey?: (item: T) => string;
  tree?: {
    level: (item: T) => number;
    expanded: (item: T) => boolean | undefined;
    expand: (item: T) => void;
    collapse: (item: T) => void;
    parent: (index: number) => number;
    focus?: (item: T, event: KeyboardEvent) => void;
  };
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!onSelectAll) return;
    return registerFocusedEdit((action, focus) => {
      if (!ref.current || focus !== ref.current) return false;
      if (action === "selectAll") onSelectAll();
      else
        focus.dispatchEvent(
          new ClipboardEvent("copy", { bubbles: true, cancelable: true }),
        );
      return true;
    });
  }, [onSelectAll]);
  const [internalFocus, setInternalFocus] = useState<{
    index: number;
    key?: string;
  }>({ index: 0 });
  const keyedIndex = useMemo(
    () =>
      itemKey && internalFocus.key !== undefined
        ? items.findIndex((item) => itemKey(item) === internalFocus.key)
        : -1,
    [items, itemKey, internalFocus.key],
  );
  const focus =
    activeIndex ?? (keyedIndex >= 0 ? keyedIndex : internalFocus.index);
  const setFocus = useCallback(
    (index: number) => {
      if (onActiveIndexChange) onActiveIndexChange(index);
      else setInternalFocus({ index, key: itemKey?.(items[index]) });
    },
    [items, itemKey, onActiveIndexChange],
  );
  const generatedId = useId();
  const baseId = id ?? generatedId;
  const focusIndex = Math.min(focus, Math.max(0, items.length - 1));
  const virtual = useVirtualizer({
    count: items.length,
    getScrollElement: () => ref.current,
    estimateSize: () => 30,
    overscan: 8,
    // Dock tabs stay mounted while hidden. Preserve their last rendered range
    // so showing a tab has rows before the next ResizeObserver notification.
    observeElementRect: (instance, notify) =>
      observeElementRect(instance, (rect) => {
        if (rect.height > 0 && rect.width > 0) notify(rect);
      }),
  });
  const virtualItems = virtual.getVirtualItems();
  const offset = virtual.scrollOffset ?? 0;
  const height = virtual.scrollRect?.height ?? 0;
  const visibleItems = useMemo(
    () =>
      onVisibleItemsChange
        ? virtualItems
            .filter((row) => row.end > offset && row.start < offset + height)
            .filter((row) => row.index < items.length)
            .map((row) => items[row.index])
        : null,
    [virtualItems, items, offset, height, onVisibleItemsChange],
  );
  useEffect(() => {
    if (visibleItems) onVisibleItemsChange?.(visibleItems);
  }, [visibleItems, onVisibleItemsChange]);
  useEffect(() => {
    if (activeIndex !== undefined && items.length)
      virtual.scrollToIndex(focusIndex);
  }, [activeIndex, focusIndex, items.length, virtual]);
  useEffect(() => {
    if (
      revealIndex === undefined ||
      revealIndex < 0 ||
      revealIndex >= items.length
    )
      return;
    if (revealScroll) virtual.scrollToIndex(revealIndex, { align: "center" });
    setFocus(revealIndex);
    ref.current?.focus({ preventScroll: true });
    onRevealComplete?.();
  }, [
    revealIndex,
    revealScroll,
    items.length,
    virtual,
    setFocus,
    onRevealComplete,
  ]);
  return (
    <div
      ref={ref}
      id={baseId}
      style={
        fitContent
          ? {
              flex: "0 1 auto",
              height: Math.max(1, Math.min(items.length, 12)) * 30,
              maxHeight: "45vh",
            }
          : undefined
      }
      className="virtual-list"
      role={tree ? "tree" : "listbox"}
      aria-label={label}
      aria-multiselectable={multiple || undefined}
      tabIndex={0}
      aria-activedescendant={
        items.length ? `${baseId}-${focusIndex}` : undefined
      }
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (
          onSelectAll &&
          (e.metaKey || e.ctrlKey) &&
          e.key.toLowerCase() === "a"
        ) {
          e.preventDefault();
          onSelectAll();
          return;
        }
        const move = (next: number) => {
          if (!items.length) return;
          next = Math.max(0, Math.min(items.length - 1, next));
          setFocus(next);
          virtual.scrollToIndex(next);
          if (tree) tree.focus?.(items[next], e);
        };
        if (e.key === "Home" || e.key === "End") {
          e.preventDefault();
          move(e.key === "Home" ? 0 : items.length - 1);
          return;
        }
        const item = items[focusIndex];
        if (
          onContextMenu &&
          item &&
          (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10"))
        ) {
          e.preventDefault();
          const row =
            document
              .getElementById(`${baseId}-${focusIndex}`)
              ?.getBoundingClientRect() ??
            e.currentTarget.getBoundingClientRect();
          onContextMenu(item, { x: row.left + 16, y: row.bottom });
          return;
        }
        if (tree && item && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
          e.preventDefault();
          const expanded = tree.expanded(item);
          if (e.key === "ArrowRight") {
            if (expanded === false) tree.expand(item);
            else if (
              expanded === true &&
              items[focusIndex + 1] &&
              tree.level(items[focusIndex + 1]) > tree.level(item)
            )
              move(focusIndex + 1);
          } else if (expanded === true) tree.collapse(item);
          else move(tree.parent(focusIndex));
          return;
        }
        if (e.key === "ArrowDown" || e.key === "ArrowUp") {
          e.preventDefault();
          const next = Math.max(
            0,
            Math.min(
              items.length - 1,
              focusIndex + (e.key === "ArrowDown" ? 1 : -1),
            ),
          );
          move(next);
        }
        if ((e.key === "Enter" || e.key === " ") && items[focusIndex]) {
          e.preventDefault();
          onSelect(items[focusIndex], e);
        }
      }}
    >
      <div
        style={{
          height: virtual.getTotalSize(),
          paddingTop: virtualItems[0]?.start,
        }}
      >
        {virtualItems.map((row) => (
          <div
            role={tree ? "treeitem" : "option"}
            aria-level={tree?.level(items[row.index])}
            aria-expanded={tree?.expanded(items[row.index])}
            aria-selected={selected?.(items[row.index]) ?? false}
            id={`${baseId}-${row.index}`}
            key={itemKey?.(items[row.index]) ?? row.key}
            className={`list-row ${row.index === focusIndex ? "focused-row" : ""}`}
            style={{ height: row.size }}
            onContextMenu={
              onContextMenu
                ? (event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    setFocus(row.index);
                    onContextMenu(items[row.index], {
                      x: event.clientX,
                      y: event.clientY,
                    });
                  }
                : undefined
            }
            onClick={(event) => {
              setFocus(row.index);
              ref.current?.focus({ preventScroll: true });
              onSelect(items[row.index], event);
            }}
            onDoubleClick={
              onDoubleClick
                ? (event) => onDoubleClick(items[row.index], event)
                : undefined
            }
          >
            {render(items[row.index], row.index)}
          </div>
        ))}
      </div>
    </div>
  );
}
