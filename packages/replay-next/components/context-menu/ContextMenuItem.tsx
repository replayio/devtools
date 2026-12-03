import { CSSProperties, ReactNode, useContext } from "react";
import { Header, MenuItem, Separator } from "react-aria-components";

import { ContextMenuContext } from "./ContextMenuContext";
import styles from "./ContextMenu.module.css";

export function ContextMenuItem({
  children,
  className,
  closeOnSelect = true,
  dataTestId,
  dataTestName = "ContextMenuItem",
  dataTestState,
  disabled = false,
  onSelect,
  style,
  textValue,
}: {
  children: ReactNode;
  className?: string;
  // Items that toggle a setting keep the menu open, so several can be changed in a row.
  closeOnSelect?: boolean;
  dataTestId?: string;
  dataTestName?: string;
  dataTestState?: string;
  disabled?: boolean;
  onSelect?: () => void;
  style?: CSSProperties;
  // What typing a letter matches against; only needed when the children aren't plain text.
  textValue?: string;
}) {
  const { hideMenu } = useContext(ContextMenuContext);

  const onAction = () => {
    onSelect?.();
    if (closeOnSelect) {
      hideMenu();
    }
  };

  return (
    <MenuItem
      className={className ? `${styles.Item} ${className}` : styles.Item}
      data-test-id={dataTestId}
      data-test-name={dataTestName}
      data-test-state={dataTestState}
      isDisabled={disabled}
      onAction={onAction}
      style={style}
      textValue={textValue ?? (typeof children === "string" ? children : undefined)}
    >
      {children}
    </MenuItem>
  );
}

export function ContextMenuDivider({ className }: { className?: string }) {
  return <Separator className={className ? `${styles.Divider} ${className}` : styles.Divider} />;
}

export function ContextMenuCategory({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <Header className={className ? `${styles.Category} ${className}` : styles.Category}>
      {children}
    </Header>
  );
}
