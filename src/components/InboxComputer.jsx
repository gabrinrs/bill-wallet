import { useRef, useState } from 'react'
import { FileText, Trash2 } from 'lucide-react'
import { formatEuro, formatData, getStatoBolletta } from '../lib/helpers'

// Cestino con conferma, solo da computer: con il mouse non si può trascinare la riga come sul telefono.
export function EliminaBolletta({ nome, onElimina }) {
  const finestra = useRef(null)
  const [stato, setStato] = useState('')

  const elimina = async () => {
    setStato('attesa')
    try {
      await onElimina()
    } catch (e) {
      console.error('Errore eliminazione bolletta:', e)
      setStato('errore')
    }
  }

  return (
    <span className="hidden lg:inline-flex" onClick={e => e.stopPropagation()}>
      <button onClick={() => { setStato(''); finestra.current.showModal() }} title="Elimina bolletta" aria-label={`Elimina la bolletta ${nome}`} className="p-1.5 rounded-lg text-red-600 hover:bg-red-50">
        <Trash2 size={18} aria-hidden="true" />
      </button>
      <dialog
        ref={finestra}
        aria-label="Eliminare la bolletta?"
        onClick={e => { if (e.target === e.currentTarget) e.currentTarget.close() }}
        className="m-auto w-full max-w-sm rounded-2xl p-0 text-left whitespace-normal backdrop:bg-black/40"
      >
        <div className="p-5 space-y-3">
          <p className="font-semibold text-gray-900">Eliminare la bolletta?</p>
          <p className="text-sm text-gray-600">{nome}. Questa azione non si può annullare.</p>
          {stato === 'errore' && <p role="alert" className="text-sm text-red-600">Non siamo riusciti a eliminarla. Riprova.</p>}
          <div className="flex gap-2 pt-1">
            <button autoFocus onClick={() => finestra.current.close()} className="flex-1 py-2.5 rounded-xl border border-gray-300 text-sm font-medium text-gray-700">Annulla</button>
            <button onClick={elimina} disabled={stato === 'attesa'} className="flex-1 py-2.5 rounded-xl bg-red-600 text-white text-sm font-medium disabled:opacity-60">Elimina</button>
          </div>
        </div>
      </dialog>
    </span>
  )
}

// Inbox come tabella, visibile solo da computer. Sul telefono resta l'elenco di App.jsx.
// CategoriaIcon, Badge, AumentoBadge e apriPdf arrivano da App.jsx, dove sono già usati altrove.
export default function InboxComputer({ bollette, onSelectContratto, onDeleteBolletta, apriPdf, CategoriaIcon, Badge, AumentoBadge }) {
  return (
    <div className="hidden lg:block bg-white rounded-2xl border border-gray-100 shadow-sm px-4 py-2">
      <table className="w-full text-sm text-left">
        <thead>
          <tr className="text-xs text-bolly-700">
            <th scope="col" className="p-2 font-semibold">Fornitore</th>
            <th scope="col" className="p-2 font-semibold">Arrivata</th>
            <th scope="col" className="p-2 font-semibold">Scade</th>
            <th scope="col" className="p-2 font-semibold text-right">Importo</th>
            <th scope="col" className="p-2 pl-6 font-semibold">Stato</th>
            <th scope="col" className="p-2"><span className="sr-only">Azioni</span></th>
          </tr>
        </thead>
        <tbody>
          {bollette.map(b => {
            const nome = b.contratto?.fornitore || b.descrizione_libera || 'Bolletta'
            const importo = b.importo ? formatEuro(b.importo) : '—'
            return (
              <tr
                key={b.id}
                onClick={b.contratto ? () => onSelectContratto(b.contratto.id) : undefined}
                className={`border-t border-gray-100 ${b.contratto ? 'cursor-pointer hover:bg-bolly-50/50' : ''}`}
              >
                <td className="p-2">
                  <div className="flex items-center gap-3">
                    <CategoriaIcon categoriaId={b.contratto?.categoria || 'altro'} />
                    {b.contratto
                      ? <button className="font-semibold text-gray-900 text-left">{nome}</button>
                      : <span className="font-semibold text-gray-900">{nome}</span>}
                    <AumentoBadge pct={b.aumento_pct} />
                  </div>
                </td>
                <td className="p-2 text-gray-600 whitespace-nowrap">{b.created_at ? formatData(b.created_at) : '—'}</td>
                <td className="p-2 text-gray-600 whitespace-nowrap">{b.scadenza ? formatData(b.scadenza) : '—'}</td>
                <td className="p-2 text-right whitespace-nowrap">
                  <p className="font-bold text-gray-900">{importo}</p>
                  {b.consumo && b.unita_misura && <p className="text-xs text-gray-500">{Number(b.consumo).toLocaleString('it-IT')} {b.unita_misura}</p>}
                </td>
                <td className="p-2 pl-6 whitespace-nowrap">{b.pagata || b.scadenza ? <Badge stato={getStatoBolletta(b, b.contratto)} /> : '—'}</td>
                <td className="p-2">
                  <div className="flex items-center justify-end">
                  {b.pdf_url && (
                    <a href={b.pdf_url} target="_blank" rel="noopener noreferrer" onClick={e => apriPdf(e, b.pdf_url)} title="Apri PDF" aria-label={`Apri il PDF di ${nome}`} className="inline-flex p-1.5 rounded-lg text-bolly-600 hover:bg-bolly-50">
                      <FileText size={18} aria-hidden="true" />
                    </a>
                  )}
                  <EliminaBolletta nome={`${nome}, ${importo}`} onElimina={() => onDeleteBolletta(b.id)} />
                  </div>
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}
