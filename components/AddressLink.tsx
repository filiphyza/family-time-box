import React from 'react';

interface Props extends Omit<React.AnchorHTMLAttributes<HTMLAnchorElement>, 'href' | 'onClick'> {
  /** The query of an address (utils/route), or '' for the app's own. */
  to: string;
  onOpen: (event: React.MouseEvent) => void;
  /** Given while clicks select instead of opening: then it is a switch, not a link. */
  pressed?: boolean | 'mixed';
  [data: `data-${string}`]: string | undefined;
}

/** A link inside the app: a click opens it here, and the browser's own ways (new tab, "Copy link") work too. */
export const AddressLink: React.FC<React.PropsWithChildren<Props>> = ({ to, onOpen, pressed, children, ...rest }) => (
  <a {...rest} href={to || './'} draggable={false} role={pressed === undefined ? undefined : 'button'} aria-pressed={pressed}
    onKeyDown={pressed === undefined ? undefined : event => { if (event.key === ' ') { event.preventDefault(); event.currentTarget.click(); } }}
    onClick={event => {
      if (pressed === undefined && (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey)) return;
      event.preventDefault();
      onOpen(event);
    }}>{children}</a>
);
