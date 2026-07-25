import { sendEmail } from './resend'
import { APP_NAME, getBaseUrl } from './appConfig'

type AssignedTeamMember = { email: string; name: string }
type AssignedContact = { name: string; phone: string }

// Notifica via email al membro a cui è stato assegnato un nuovo contatto in round-robin.
// Best-effort: un fallimento Resend non deve mai bloccare l'assegnazione, solo essere loggato.
// Se manca la configurazione email (RESEND_API_KEY/AUTH_SENDER), l'errore viene ingoiato qui.
export async function notifyLeadAssignment(teamMember: AssignedTeamMember, contact: AssignedContact): Promise<void> {
  try {
    const baseUrl = getBaseUrl()
    const inboxLink = baseUrl ? `<p>Apri <a href="${baseUrl}/inbox">l'inbox</a> per rispondere.</p>` : ''
    await sendEmail({
      to: teamMember.email,
      subject: `Nuovo contatto assegnato: ${contact.name}`,
      html: `<p>Ciao ${teamMember.name},</p><p>Ti è stato assegnato un nuovo contatto su ${APP_NAME}: <strong>${contact.name}</strong> (${contact.phone}).</p>${inboxLink}`,
    })
  } catch (e) {
    console.error('[assignment] invio notifica fallito per', teamMember.email, e)
  }
}
