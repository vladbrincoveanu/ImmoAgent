import { withdrawalNotice } from '@/lib/withdrawal';
import { WithdrawForm } from './WithdrawForm';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Vertrag widerrufen', robots: { index: false } };

export default function Withdrawal() {
  return <main className="wrap max-w-2xl py-10" lang="de-AT">
    <h1 className="text-3xl font-semibold">Vertrag widerrufen</h1>
    <p className="my-4">Für den Widerruf deines Pro-Abos brauchst du keine Anmeldung. Wir schicken dir eine Eingangsbestätigung per E-Mail.</p>
    <WithdrawForm />
    <article className="mt-8 whitespace-pre-line leading-relaxed">{withdrawalNotice()}</article>
  </main>;
}
