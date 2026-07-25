// Split euristico "a spanne" per contatti creati da webhook (WhatsApp/Skool), che
// arrivano solo con un nome completo in una stringa sola: ultima parola = cognome,
// tutto il resto = nome — gestisce meglio nomi/cognomi composti italiani ("Anna Maria
// Rossi" -> nome "Anna Maria", cognome "Rossi") di uno split sulla prima parola.
export function splitFullName(fullName: string): { firstName: string; lastName: string | null } {
  const parts = fullName.trim().split(/\s+/).filter(Boolean)
  if (parts.length === 0) return { firstName: '', lastName: null }
  if (parts.length === 1) return { firstName: parts[0], lastName: null }
  return { firstName: parts.slice(0, -1).join(' '), lastName: parts[parts.length - 1] }
}
