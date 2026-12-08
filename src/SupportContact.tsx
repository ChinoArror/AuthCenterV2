import React from 'react';
import { ExternalLink, LifeBuoy, Mail } from 'lucide-react';

type Contact = { heading: string; message: string; email: string | null; url: string | null; hours: string | null };

/** The administrator contact configured by the Owner in Billing (Support contact), for accounts or access on hold. */
export function SupportContact() {
  const [contact, setContact] = React.useState<Contact | null>(null);
  React.useEffect(() => {
    let live = true;
    fetch('/api/support-contact').then((r) => (r.ok ? r.json() : null)).then((body) => { if (live && body?.heading) setContact(body); }).catch(() => {});
    return () => { live = false; };
  }, []);
  if (!contact) return null;
  return (
    <div className="support-contact" role="note" aria-label={contact.heading}>
      <strong><LifeBuoy size={16} aria-hidden="true" /> {contact.heading}</strong>
      <p>{contact.message}</p>
      {contact.email && <a href={`mailto:${contact.email}`}><Mail size={14} aria-hidden="true" /> {contact.email}</a>}
      {contact.url && <a href={contact.url} target="_blank" rel="noopener noreferrer"><ExternalLink size={14} aria-hidden="true" /> Get help</a>}
      {contact.hours && <span className="support-contact-hours">{contact.hours}</span>}
    </div>
  );
}
