import {
  KeyboardEvent,
  MouseEvent,
  ReactNode,
  UIEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Menu, Popover } from "react-aria-components";

import { ContextMenuContext } from "./ContextMenuContext";
import styles from "./ContextMenu.module.css";

export type ContextMenuOptions = {
  // "auto-cursor" opens the menu where the pointer was, "auto-target" below the trigger.
  alignTo?: "auto-cursor" | "auto-target";
  dataTestId?: string;
  dataTestName?: string;
  onHide?: () => void;
  onShow?: (event: UIEvent) => void;
  // Only a pointer opens the menu, not the trigger's keyboard shortcuts.
  requireClickToShow?: boolean;
};

type OpenState = {
  // Where the menu is anchored, in viewport coordinates.
  anchor: { x: number; y: number } | null;
  focusFirstItem: boolean;
};

const KEYS_THAT_OPEN = new Set(["ArrowDown", "ArrowUp", "ContextMenu", "Enter", " "]);

export function isMouseEvent(event: UIEvent): event is MouseEvent {
  return "clientX" in event && "clientY" in event;
}

// Shows a React Aria menu in a popover next to the element that triggered it.
//
// Spread `onContextMenu` (and, for keyboard support, `onKeyDown`) onto the trigger, and render
// `contextMenu` anywhere. React Aria owns everything else: keyboard navigation, focus
// management, and closing on Escape or a click outside. As with any modal React Aria popover,
// the rest of the page is inert and can't be scrolled while the menu is open.
export function useContextMenu(children: ReactNode, options: ContextMenuOptions = {}) {
  const {
    alignTo = "auto-cursor",
    dataTestId,
    dataTestName = "ContextMenu",
    onHide,
    onShow,
    requireClickToShow = false,
  } = options;

  const [openState, setOpenState] = useState<OpenState | null>(null);
  const triggerRef = useRef<Element | null>(null);

  const committedRef = useRef({ onHide, openState });
  useEffect(() => {
    committedRef.current = { onHide, openState };
  });

  const hideMenu = useCallback(() => {
    const { onHide, openState } = committedRef.current;
    if (openState == null) {
      return;
    }

    committedRef.current.openState = null;
    setOpenState(null);
    onHide?.();
  }, []);

  const showMenu = (event: UIEvent) => {
    // An inner trigger already opened its own menu.
    if (event.defaultPrevented) {
      return;
    }
    event.preventDefault();

    onShow?.(event);

    triggerRef.current = event.currentTarget;

    const fromPointer = isMouseEvent(event);
    setOpenState({
      anchor:
        fromPointer && alignTo === "auto-cursor" ? { x: event.clientX, y: event.clientY } : null,
      focusFirstItem: !fromPointer,
    });
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (openState !== null || requireClickToShow) {
      return;
    }
    if (KEYS_THAT_OPEN.has(event.key)) {
      showMenu(event);
    }
  };

  const context = useMemo(() => ({ hideMenu }), [hideMenu]);

  const anchor = openState?.anchor ?? null;
  const getTargetRect = useMemo(
    () => (anchor ? () => new DOMRect(anchor.x, anchor.y, 0, 0) : undefined),
    [anchor]
  );

  let contextMenu: ReactNode = null;
  if (openState !== null) {
    contextMenu = (
      <ContextMenuContext.Provider value={context}>
        <Popover
          className={styles.Popover}
          getTargetRect={getTargetRect}
          isOpen
          offset={0}
          onOpenChange={isOpen => {
            if (!isOpen) {
              hideMenu();
            }
          }}
          placement="bottom start"
          shouldFlip
          triggerRef={triggerRef}
        >
          <Menu
            aria-label="Context menu"
            autoFocus={openState.focusFirstItem ? "first" : true}
            className={styles.Menu}
            data-context-menu
            data-test-id={dataTestId}
            data-test-name={dataTestName}
          >
            {children}
          </Menu>
        </Popover>
      </ContextMenuContext.Provider>
    );
  }

  return {
    contextMenu,
    hideMenu,
    onContextMenu: showMenu,
    onKeyDown,
  };
}
