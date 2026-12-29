---
layout: page
ref: privacy
title: Informativa sulla privacy
description: "Che cosa fa minima con i tuoi dati: restano sul dispositivo, a meno che tu non attivi la sincronizzazione con il tuo spazio di archiviazione."
permalink: /it/privacy/
---

Questa informativa riguarda minima, il lettore di ebook per Android, iOS, iPadOS e Linux, e questo sito. minima è realizzata da Paolo Santucci, titolare del trattamento. Per qualsiasi domanda scrivi a [{{ site.email }}](mailto:{{ site.email }}).

Ultimo aggiornamento: 29 dicembre 2026
{: .updated}

## In breve

- Non raccolgo alcun dato tramite minima. Non esistono account o server di minima, e l'app non contiene telemetria, pubblicità o tracciatori.
- Libri, evidenziazioni e note restano sul tuo dispositivo.
- Se attivi la sincronizzazione, minima invia la tua libreria all'account Dropbox o alla cartella WebDAV che hai scelto, e da nessun'altra parte.

## Che cosa resta sul dispositivo

minima conserva nel proprio spazio, sul tuo dispositivo:

- i file EPUB che importi, con titolo, autore, copertina e altri dettagli
- le evidenziazioni e le note
- il punto a cui sei in ogni libro, quando l'hai letto l'ultima volta, i libri che hai finito e la tua velocità di lettura stimata, che serve a calcolare il tempo che manca alla fine del capitolo
- le impostazioni

Io non posso vedere nulla di tutto questo. minima funziona senza connessione e senza account.

Se hai attivato il backup del dispositivo, per esempio quello di iCloud o di Google, il sistema può includervi i dati dell'app. Quel backup è gestito da Apple o da Google e lo controlli dalle impostazioni del dispositivo.

## Se attivi la sincronizzazione

La sincronizzazione è disattivata finché non colleghi un account Dropbox o una cartella WebDAV e approvi che cosa verrà inviato. Da quel momento parte solo quando la chiedi tu. minima invia allora a quello spazio:

- i dettagli dei libri della tua libreria, come titolo e autore
- le evidenziazioni e le note
- per ogni dispositivo, il punto a cui sei in ogni libro, quando l'hai letto l'ultima volta e la tua velocità di lettura, insieme a un codice casuale che distingue i tuoi dispositivi
- i libri che hai finito o rimosso
- i file EPUB e piccole immagini delle copertine

minima invia questi dati direttamente dal tuo dispositivo al tuo spazio, con una connessione cifrata (HTTPS). Non passano da me. minima non aggiunge una propria cifratura ai file, quindi il fornitore dello spazio, e chiunque abbia accesso a quella cartella, potrebbe leggerli.

Come per ogni servizio su internet, il fornitore riceve anche dati tecnici come il tuo indirizzo IP. Il modo in cui tratta i tuoi dati è descritto nella sua informativa: per Dropbox, l'[informativa sulla privacy di Dropbox](https://www.dropbox.com/privacy); per WebDAV, quella di chi gestisce il server.

### Le tue credenziali

Con Dropbox accedi dalla pagina di Dropbox, nel tuo browser. minima non vede mai la tua password di Dropbox: riceve una chiave di accesso. Quella chiave, oppure il nome utente e la password o il token della cartella WebDAV, è conservata nell'archivio sicuro del sistema: il Portachiavi su iOS e iPadOS, un archivio protetto dal Keystore su Android, il portachiavi di sistema su Linux. Serve solo a raggiungere lo spazio che hai scelto.

## Quando esporti o condividi

Se esporti evidenziazioni, note o la mappa di un libro, minima scrive i file nella cartella che indichi. Se condividi una nota o una citazione, la riceve l'app che scegli. Da quel momento tutto dipende da quella cartella o da quell'app. Se la cartella è a sua volta sincronizzata, per esempio con iCloud Drive, i file esportati finiscono anche lì.

minima può aprire solo i file e le cartelle che scegli tu. Non chiede l'accesso a posizione, contatti, fotocamera o microfono.

## Per quanto tempo restano i dati e come eliminarli

I dati restano sul dispositivo finché non li elimini.

- **Cancella evidenziazioni e note**, nel menu di un libro, le elimina per quel libro.
- **Rimuovi dalla libreria** nasconde un libro, così puoi ripristinarlo in seguito. I suoi dati restano sul dispositivo.
- **Su telefono o tablet**, disinstallare minima elimina tutto ciò che l'app vi conservava.
- **Su Linux**, dopo la disinstallazione può restare la cartella dei dati, che puoi eliminare tu.

Se hai usato la sincronizzazione, una copia si trova anche nel tuo spazio:

- **Disconnetti**, nelle Impostazioni, elimina le credenziali dal dispositivo. Non elimina ciò che è già stato inviato. Per Dropbox puoi anche revocare l'accesso di minima dalle app collegate del tuo account Dropbox.
- Rimuovere un libro o un'evidenziazione in minima non li cancella dal tuo spazio. Il file del libro resta lì, e il file di sincronizzazione può conservare versioni precedenti di evidenziazioni e note.
- Per cancellare tutto, elimina i file che minima ha messo nel tuo spazio: in Dropbox sono nella cartella dell'app, dentro `Apps` (il nome può cambiare con la lingua dell'account), e con WebDAV nella cartella che hai scelto. Fallo dopo aver disconnesso i tuoi dispositivi, altrimenti la sincronizzazione successiva può inviare di nuovo i dati.

Non ho una copia dei tuoi dati, quindi non posso eliminarli o recuperarli al posto tuo.

## Se mi scrivi

Se mi mandi un'email ricevo il tuo indirizzo e quello che scrivi. Li uso solo per risponderti e risolvere il problema, e li elimino quando non servono più, o prima se me lo chiedi.

Il pulsante per il feedback di questo sito e le email per candidarsi come tester si aprono nella tua app di posta: non ricevo nulla finché non le invii, e prima puoi leggere e cambiare tutto. Se ti candidi come tester, uso il tuo indirizzo anche per mandarti l'invito.

## Se provi una beta

Le beta per telefoni e tablet passano da TestFlight di Apple e da Google Play, che trattano i tuoi dati secondo le proprie informative.

- **TestFlight** mi mostra dati tecnici sul tuo dispositivo e sull'uso della beta, come modello, versione del sistema, sessioni e arresti anomali, e i commenti che invii da lì. Se hai ricevuto l'invito per email vedo anche il tuo nome e indirizzo; se hai usato il link pubblico, per me resti in forma anonima.
- **Su Android** ti iscrivi a un gruppo Google. Vedo l'indirizzo e il nome con cui ti iscrivi e li uso solo per gestire il test. Puoi lasciare il gruppo quando vuoi.

## Gli store

Se scarichi minima dall'App Store o da Google Play, Apple o Google trattano i tuoi dati secondo le proprie informative. Possono mostrarmi statistiche sui download e, se hai accettato di condividerle con gli sviluppatori, segnalazioni di arresti anomali. minima non invia segnalazioni di questo tipo.

Se scarichi la versione per Linux da GitHub, GitHub tratta i tuoi dati secondo la propria [informativa sulla privacy](https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement) (in inglese).

## Questo sito

Questo sito non usa cookie né strumenti di analisi. Se scegli un aspetto per il sito, la scelta viene salvata nel tuo browser e non viene inviata a nessuno. Il sito è ospitato da GitHub Pages, che registra gli indirizzi IP dei visitatori per motivi di sicurezza: vedi l'[informativa sulla privacy di GitHub](https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement) (in inglese).

## Minori

minima non si rivolge in particolare ai minori e non raccoglie dati di nessuno, a qualsiasi età.

## I tuoi diritti

Leggi come il GDPR ti danno il diritto di vedere, correggere, cancellare o ricevere i dati che qualcuno conserva su di te, di opporti al loro uso e di presentare un reclamo all'autorità di controllo, in Italia il Garante per la protezione dei dati personali. Gli unici tuoi dati che potrei avere sono le email che mi hai mandato: scrivi a [{{ site.email }}](mailto:{{ site.email }}) e me ne occuperò.

## Modifiche

Se minima inizierà a trattare i dati in modo diverso, aggiornerò questa pagina e la sua data. Le versioni precedenti restano visibili nella [cronologia pubblica di questo sito]({{ site.repository_url }}/commits/minima-website/it/privacy.md).
