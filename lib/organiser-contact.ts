
export type ContactField = "name" | "email" | "phone";

export const CONTACT_FIELDS: { field: ContactField; label: string }[] = [
  { field: "name", label: "Contact name" },
  { field: "email", label: "Email" },
  { field: "phone", label: "Phone" },
];

export type ContactVisibility = Record<ContactField, boolean>;
export type ContactOverride = Record<ContactField, boolean | null>;

export const DEFAULT_CONTACT_VISIBILITY: ContactVisibility = { name: true, email: true, phone: false };

export const NO_CONTACT_OVERRIDE: ContactOverride = { name: null, email: null, phone: null };

export type OrganiserContact = {
  name: string | null;
  email: string | null;
  phone: string | null;
  instagram: string | null;
};

export type ContactDisplayColumns = {
  showContactName: boolean | null;
  showContactEmail: boolean | null;
  showContactPhone: boolean | null;
};

export type OrganiserContactSource = ContactDisplayColumns & {
  contactName: string | null;
  contactEmail: string | null;
  phone: string | null;
  instagram: string | null;
};

export const organiserContactSelect = {
  contactName: true,
  contactEmail: true,
  phone: true,
  instagram: true,
  showContactName: true,
  showContactEmail: true,
  showContactPhone: true,
} as const;

export const eventContactSelect = {
  showContactName: true,
  showContactEmail: true,
  showContactPhone: true,
} as const;

export function visibilityFromColumns(columns: Partial<ContactDisplayColumns>): ContactVisibility {
  return {
    name: columns.showContactName ?? DEFAULT_CONTACT_VISIBILITY.name,
    email: columns.showContactEmail ?? DEFAULT_CONTACT_VISIBILITY.email,
    phone: columns.showContactPhone ?? DEFAULT_CONTACT_VISIBILITY.phone,
  };
}

export function overrideFromColumns(columns: Partial<ContactDisplayColumns>): ContactOverride {
  return {
    name: columns.showContactName ?? null,
    email: columns.showContactEmail ?? null,
    phone: columns.showContactPhone ?? null,
  };
}

export function effectiveVisibility(organisation: ContactVisibility, event: ContactOverride): ContactVisibility {
  return {
    name: event.name ?? organisation.name,
    email: event.email ?? organisation.email,
    phone: event.phone ?? organisation.phone,
  };
}

function present(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

export function resolveOrganiserContact(
  organiser: OrganiserContactSource,
  event: Partial<ContactDisplayColumns> = {},
): OrganiserContact | null {
  const show = effectiveVisibility(visibilityFromColumns(organiser), overrideFromColumns(event));
  const contact: OrganiserContact = {
    name: show.name ? present(organiser.contactName) : null,
    email: show.email ? present(organiser.contactEmail) : null,
    phone: show.phone ? present(organiser.phone) : null,
    instagram: present(organiser.instagram),
  };
  return hasContact(contact) ? contact : null;
}

export function hasContact(contact: OrganiserContact): boolean {
  return !!(contact.name || contact.email || contact.phone || contact.instagram);
}

export function telHref(phone: string): string {
  return `tel:${phone.replace(/[^\d+]/g, "")}`;
}
