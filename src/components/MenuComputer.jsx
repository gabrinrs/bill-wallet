import { Home, CalendarDays, Inbox, Bell, Plus, Menu } from 'lucide-react'

// Menu a sinistra, visibile solo da computer (finestra da 1024px in su).
// Sul telefono resta la barra in basso di App.jsx: stesse voci, stesse azioni.
export default function MenuComputer({ screen, onVai, onInbox, onNotifiche, nuoveBollette, notifiche }) {
  const voci = [
    { id: 'dashboard', nome: 'Home', Icona: Home, vai: () => onVai('dashboard') },
    { id: 'calendario', nome: 'Calendario', Icona: CalendarDays, vai: () => onVai('calendario') },
    { id: 'bollette', nome: 'Inbox', Icona: Inbox, vai: onInbox, pallino: nuoveBollette },
    { id: 'notifiche', nome: 'Notifiche', Icona: Bell, vai: onNotifiche, numero: notifiche },
  ]

  return (
    <nav aria-label="Menu principale" className="hidden lg:flex flex-col gap-1 w-56 shrink-0 overflow-y-auto bg-bolly-700 px-3 py-6">
      <p className="font-pacifico text-3xl text-white px-3 pb-5">Bolly</p>
      {voci.map(({ id, nome, Icona, vai, pallino, numero }) => (
        <button
          key={id}
          onClick={vai}
          aria-current={screen === id ? 'page' : undefined}
          className={`flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm font-medium focus-visible:outline-white ${screen === id ? 'bg-white text-bolly-700' : 'text-bolly-50 hover:bg-bolly-600'}`}
        >
          <Icona size={20} aria-hidden="true" />
          <span className="flex-1 text-left">{nome}</span>
          {pallino && <span className="w-2.5 h-2.5 rounded-full bg-corallo-400"><span className="sr-only">Nuove bollette</span></span>}
          {numero > 0 && <span className="min-w-[20px] h-5 px-1 rounded-full bg-red-600 text-white text-xs font-bold flex items-center justify-center">{numero}</span>}
        </button>
      ))}
      <button
        onClick={() => onVai('aggiungi')}
        className="mt-4 flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm font-semibold bg-bolly-100 text-bolly-900 hover:bg-white focus-visible:outline-white"
      >
        <Plus size={20} aria-hidden="true" />Aggiungi
      </button>
      <button
        onClick={() => onVai('menu')}
        aria-current={screen === 'menu' ? 'page' : undefined}
        className={`mt-auto flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm font-medium focus-visible:outline-white ${screen === 'menu' ? 'bg-white text-bolly-700' : 'text-bolly-50 hover:bg-bolly-600'}`}
      >
        <Menu size={20} aria-hidden="true" />Profilo e altro
      </button>
    </nav>
  )
}
