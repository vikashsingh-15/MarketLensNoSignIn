import { ChevronDown, ChevronUp } from 'lucide-react';
import { useState, type ReactNode } from 'react';

interface CollapsibleSectionProps {
  title: ReactNode;
  subtitle?: ReactNode;
  children: ReactNode;
  defaultOpen?: boolean;
}

export function CollapsibleSection({ title, subtitle, children, defaultOpen = true }: CollapsibleSectionProps) {
  const [open, setOpen] = useState(defaultOpen);
  return <section className="collapsible-subsection">
    <button type="button" className="subsection-toggle" onClick={() => setOpen((value) => !value)} aria-expanded={open}>
      <span className="subsection-toggle-text">
        <h3>{title}</h3>
        {subtitle && <p>{subtitle}</p>}
      </span>
      <span className="subsection-toggle-icon">{open ? <ChevronUp size={16}/> : <ChevronDown size={16}/>}</span>
    </button>
    {open && <div className="subsection-body">{children}</div>}
  </section>;
}
