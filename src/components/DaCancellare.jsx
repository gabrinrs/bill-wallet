// DaCancellare.jsx — riquadro in Home con gli abbonamenti che l'utente ha deciso di cancellare
import { useState } from 'react'
import { Scissors, ExternalLink } from 'lucide-react'
import { supabase } from '../lib/supabase'
import { updateContratto } from '../lib/database'
import { PORTALI_PAGAMENTO } from '../lib/categorie'
import { formatData } from '../lib/helpers'
import { euro, traGiorni } from '../lib/gioco'
import { track } from '../lib/analytics'

const MESI = { mensile: 1, bimestrale: 2, trimestrale: 3, semestrale: 6, annuale: 12 }
const costoAnnuo = (c) => (Number(c.importo_ricorrente) || 0) * 12 / (MESI[c.frequenza] || 1)

export default function DaCancellare({ contratti, onRefresh }) {
  const [esito, setEsito] = useState('')
  const [daConfermare, setDaConfermare] = useState(null) // id: dopo il sì il contratto sparisce dalla Home
  const [occupato, setOccupato] = useState(false)
  const lista = contratti.filter(c => c.da_cancellare)
  if (!lista.length && !esito) return null

  const aggiorna = async (c, risposta, modifiche, testo) => {
    setOccupato(true)
    try {
      await updateContratto(c.id, modifiche)
      track('gioco_risposta', { risposta, domanda: c.domande_fatte })
      setEsito(testo ? await testo() : '')
      setDaConfermare(null)
      await onRefresh()
    } catch (e) {
      console.error(e)
      setEsito('Non siamo riusciti a salvare la risposta. Riprova.')
    }
    setOccupato(false)
  }

  const cancellato = (c) => aggiorna(c, 'si', { attivo: false, prossimo_addebito: null, domanda_il: null }, async () => {
    // Via anche il prossimo rinnovo già creato in automatico: non arriverà
    await supabase.from('bollette').delete().eq('contratto_id', c.id).eq('fonte', 'ricorrente_auto').eq('pagata', false).gte('scadenza', traGiorni(0))
    const { data } = await supabase.from('contratti').select('importo_ricorrente, frequenza').eq('attivo', false).eq('da_cancellare', true)
    const totale = (data || []).reduce((somma, x) => somma + costoAnnuo(x), 0)
    return `${c.fornitore} esce dalle tue spese.${totale > 0 ? ` Finora hai tagliato ${euro(totale)} l'anno.` : ''}`
  })
  // Seconda domanda dopo altri 7 giorni, poi basta: resta solo il riquadro
  const nonAncora = (c) => aggiorna(c, 'non_ancora', c.domande_fatte === 1 ? { domanda_il: traGiorni(7) } : { domande_fatte: 3 })
  const tieni = (c) => aggiorna(c, 'tengo', { da_cancellare: false, domanda_il: null, domande_fatte: 0 })

  return (
    <div className="ph-no-capture bg-white rounded-2xl border border-bolly-200 shadow-sm p-4 space-y-4">
      {esito && <p role="status" className="text-sm font-medium text-gray-900">{esito}</p>}
      {lista.map(c => {
        const domandaAperta = !c.domanda_il && (c.domande_fatte === 1 || c.domande_fatte === 2)
        const sito = PORTALI_PAGAMENTO[c.fornitore]
        if (daConfermare === c.id) return (
          <div key={c.id}>
            <p className="font-semibold text-gray-900">Togliamo {c.fornitore} dalle tue spese?</p>
            <div className="flex gap-2 mt-2">
              <button disabled={occupato} onClick={() => cancellato(c)} className="flex-1 py-2 rounded-xl bg-bolly-500 text-white text-sm font-semibold disabled:opacity-50">Sì, toglilo</button>
              <button disabled={occupato} onClick={() => setDaConfermare(null)} className="flex-1 py-2 rounded-xl border border-gray-200 text-gray-700 text-sm font-medium disabled:opacity-50">Indietro</button>
            </div>
          </div>
        )
        return (
          <div key={c.id}>
            <div className="flex items-center gap-2">
              <Scissors size={18} className="text-bolly-500 flex-shrink-0" aria-hidden="true" />
              <p className="font-semibold text-gray-900 flex-1 min-w-0">{domandaAperta ? `${c.fornitore}: l'hai cancellato?` : `${c.fornitore} · da cancellare`}</p>
              {sito && <a href={sito} target="_blank" rel="noopener noreferrer" className="text-sm font-medium text-bolly-600 flex items-center gap-1">Apri il sito<ExternalLink size={13} aria-hidden="true" /></a>}
            </div>
            {c.domanda_il && <p className="text-xs text-gray-500 mt-1">Te lo chiediamo il {formatData(c.domanda_il)}.</p>}
            <div className="flex gap-2 mt-2">
              <button disabled={occupato} onClick={() => setDaConfermare(c.id)} className="flex-1 py-2 rounded-xl bg-bolly-500 text-white text-sm font-semibold disabled:opacity-50">{domandaAperta ? 'Sì, fatto' : 'L\'ho cancellato'}</button>
              {domandaAperta && <button disabled={occupato} onClick={() => nonAncora(c)} className="flex-1 py-2 rounded-xl border border-gray-200 text-gray-700 text-sm font-medium disabled:opacity-50">Non ancora</button>}
              <button disabled={occupato} onClick={() => tieni(c)} className="flex-1 py-2 rounded-xl border border-gray-200 text-gray-700 text-sm font-medium disabled:opacity-50">Lo tengo</button>
            </div>
          </div>
        )
      })}
    </div>
  )
}
