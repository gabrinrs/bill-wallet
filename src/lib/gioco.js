// gioco.js — "Tieni o taglia": carte, conti e salvataggio della lista nell'app
import { supabase } from './supabase'
import { track } from './analytics'

export const CARTE = [
  { id: 'netflix', nome: 'Netflix' },
  { id: 'spotify', nome: 'Spotify' },
  { id: 'prime', nome: 'Amazon Prime' },
  { id: 'disney', nome: 'Disney+' },
  { id: 'dazn', nome: 'DAZN' },
  { id: 'youtube', nome: 'YouTube Premium' },
  // simili: come si chiamano gli stessi abbonamenti negli elenchi dell'app, per non creare doppioni
  { id: 'palestra', nome: 'Palestra', simili: /palestra/i },
  { id: 'cloud', nome: 'Spazio cloud', simili: /icloud|google one|dropbox|spazio cloud/i },
]
export const IMPORTI = [5, 10, 15, 20, 40] // € al mese; null = "Non lo so"

const giaPresente = (id, fornitore) => {
  const carta = CARTE.find(c => c.id === id)
  return carta.simili ? carta.simili.test(fornitore) : fornitore.trim().toLowerCase() === carta.nome.toLowerCase()
}
export const nomeCarta = (id) => CARTE.find(c => c.id === id)?.nome
export const totaleAnnuo = (voci) => voci.reduce((somma, v) => somma + (v.importo || 0) * 12, 0)
export const euro = (n) => `${Math.round(n).toLocaleString('it-IT')} €`
export const traGiorni = (giorni) => new Date(Date.now() + giorni * 86400000).toISOString().slice(0, 10)

// La lista passa dal telefono e dai dati di registrazione: si accettano solo carte e importi previsti
export const vociValide = (gioco) =>
  (Array.isArray(gioco?.voci) ? gioco.voci : [])
    .filter(v => nomeCarta(v?.id) && (v.importo === null || IMPORTI.includes(v.importo)))

const CHIAVE = 'bolly_gioco'

// Copia sul telefono: serve a chi ha già un account e a chi si registra di nuovo con la stessa email.
// Dura un giorno, così su un computer condiviso non finisce nell'account di un'altra persona.
export function ricordaGioco(gioco) {
  try { localStorage.setItem(CHIAVE, JSON.stringify(gioco)) } catch (e) { /* memoria piena o bloccata */ }
}

function giocoSulTelefono() {
  try {
    const g = JSON.parse(localStorage.getItem(CHIAVE))
    return g && Date.now() - g.il < 86400000 ? g : null
  } catch (e) { return null }
}

function scordaGioco() {
  try { localStorage.removeItem(CHIAVE) } catch (e) { /* niente da togliere */ }
}

// Un salvataggio alla volta: loadData può partire due volte insieme
let coda = Promise.resolve()
let giaSalvato = null

export function salvaGioco(session, giocato) {
  const esito = coda.then(() => salva(session, giocato))
  coda = esito.catch(() => {})
  return esito
}

async function salva(session, giocato) {
  const dati = session.user.user_metadata || {}
  const gioco = giocato || giocoSulTelefono() || dati.gioco
  if (!gioco) return null
  // Stessa partita già salvata, qui o da un altro dispositivo: si butta la copia rimasta sul telefono
  if (gioco.il === giaSalvato || gioco.il === dati.gioco_salvato) { scordaGioco(); return null }
  const voci = vociValide(gioco)

  if (voci.length) {
    const { data: presenti, error } = await supabase.from('contratti').select('id, fornitore').eq('attivo', true)
    if (error) throw error
    const trova = (v) => presenti.find(c => giaPresente(v.id, c.fornitore))
    const segno = (v) => v.taglia ? { da_cancellare: true, domanda_il: traGiorni(7), domande_fatte: 0 } : {}

    const nuovi = voci.filter(v => !trova(v)).map(v => ({
      user_id: session.user.id, categoria: 'abbonamento', fornitore: nomeCarta(v.id), domiciliazione: true,
      ricorrente: v.importo !== null, importo_ricorrente: v.importo, frequenza: v.importo !== null ? 'mensile' : null,
      da_cancellare: false, domanda_il: null, domande_fatte: 0, ...segno(v),
    }))
    if (nuovi.length) {
      const { error } = await supabase.from('contratti').insert(nuovi)
      if (error) throw error
    }
    for (const v of voci.filter(v => v.taglia && trova(v))) {
      const { error } = await supabase.from('contratti').update(segno(v)).eq('id', trova(v).id)
      if (error) throw error
    }
  }

  giaSalvato = gioco.il
  scordaGioco()
  const { error } = await supabase.auth.updateUser({ data: { gioco: null, gioco_salvato: gioco.il } })
  if (error) console.error('Partita non segnata come salvata:', error)
  track('gioco_salvato', { abbonamenti: voci.length, da_cancellare: voci.filter(v => v.taglia).length })
  return { voci, interesse: ['luce', 'gas', 'telefono'].includes(gioco.interesse) ? gioco.interesse : null }
}
