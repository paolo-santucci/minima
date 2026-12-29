---
layout: page
ref: help
title: Manuale
description: "Come si usa minima: libri, lettura, evidenziazioni e note, Obsidian, sincronizzazione e schermi e-ink."
permalink: /it/manuale/
---

minima ti mostra il libro e il tempo che manca alla fine del capitolo. Il resto aspetta che tu lo chiami: questa pagina serve per i primi giorni, e per le cose che userai due volte l'anno.

Vale per minima su Linux, Android, iPhone e iPad. minima è ancora in sviluppo, quindi la tua versione può essere un po' diversa da quella descritta qui. L'app parla italiano o inglese, secondo la lingua del dispositivo.

* Indice
{:toc .contents}

## Aggiungere i libri {#books}

Tocca il libro con il segno più {% include icon.html name="import" %} in alto nella libreria e scegli uno o più file EPUB. minima li aggiunge e ti dice quanti sono nuovi. Di ogni file tiene una copia sua, quindi l'originale puoi spostarlo o eliminarlo.

Se scegli un file che è già nella libreria, non cambia nulla. Se un file non si può aggiungere, un messaggio ne dice il nome e il motivo. Di solito è la protezione DRM, che minima non apre, oppure la dimensione: un libro può arrivare a 50 MB.

## La libreria {#library}

Tocca una copertina per aprire il libro dove l'avevi lasciato. Sopra le copertine, **Continua a leggere** ti riporta subito all'ultimo libro aperto su questo dispositivo.

I segni sulle copertine dicono a che punto sei:

- una barra sotto la copertina mostra quanto hai letto
- una spunta indica che il libro è finito
- una nuvola indica che il libro non è ancora su questo dispositivo: toccala per scaricarlo e aprirlo, toccala di nuovo per fermare il download

### Ordine e serie {#order}

**Vista** {% include icon.html name="view" %} raggruppa i libri per autore, anno di pubblicazione o titolo, e li ordina dentro ogni gruppo. Due o più libri della stessa serie diventano una scheda sola: toccala per vederli nell'ordine della serie.

### Che cosa puoi fare con un libro {#book-actions}

Tieni premuta una copertina, o fai clic con il tasto destro, per aprire il suo menu. Ci trovi solo le voci che valgono per quel libro.

| Voce | Che cosa fa |
| --- | --- |
| **Esporta…** | Porta fuori da minima le evidenziazioni, le note e la mappa del libro. Vedi [Esportazione e Obsidian](#export). |
| **Modifica dettagli…** | Corregge titolo, autori, anno, serie e numero. |
| **Segna come letto** | Mette la spunta, o la toglie se c'è già. Il punto a cui sei arrivato non cambia. |
| **Unisci con l'altra copia** | Riunisce due copie dello stesso libro. |
| **Rimuovi la copia scaricata** | Libera spazio su questo dispositivo. Evidenziazioni e note restano, e il libro si scarica di nuovo quando lo apri. |
| **Cancella evidenziazioni e note** | Le elimina da questo libro, su tutti i tuoi dispositivi. Non si può annullare. |
| **Rimuovi dalla libreria** | Toglie il libro dallo scaffale su tutti i tuoi dispositivi. Puoi ripristinarlo. |

**Modifica dettagli…** non tocca il file EPUB: i nuovi dettagli stanno in minima e arrivano sugli altri dispositivi quando sincronizzi. Se un libro ha più autori, metti `&` tra un nome e l'altro.

**Unisci con l'altra copia** compare quando due libri hanno lo stesso titolo e gli stessi autori, per esempio perché hai importato due versioni del file. Resta la copia da cui hai aperto il menu, con le evidenziazioni e le note di entrambe. Se in quella copia manca il passaggio di un'evidenziazione, minima te lo dice e non cambia nulla.

Per recuperare un libro rimosso apri **Impostazioni** {% include icon.html name="settings" %}, poi **Sincronizzazione**, poi **Libri nel cloud** (**Libri rimossi** se non sincronizzi) e tocca **Ripristina**.

## Leggere {#read}

Tocca il bordo destro della pagina per andare avanti e quello sinistro per tornare indietro, oppure scorri con il dito. Nei libri scritti da destra a sinistra i lati si scambiano.

Tocca il centro per chiamare i comandi. In alto trovi il ritorno alla libreria {% include icon.html name="library" %}, il titolo e la nuvola della sincronizzazione. In basso ci sono il punto del libro a cui sei e tre pulsanti: **Indice**, **Evidenziazioni** e **Aspetto**. Tocca di nuovo la pagina e se ne vanno.

### La riga in fondo alla pagina {#status-line}

Dice quanto tempo manca alla fine del capitolo. Toccala per vedere invece le pagine che mancano, e toccala ancora per tornare al tempo.

La stima parte da una velocità media e impara la tua, libro per libro, mentre volti pagina con un tocco o con un tasto. Le pause lunghe e i salti non contano.

### Alla fine del libro {#finished}

Dall'ultima pagina vai avanti ancora una volta e minima segna il libro come letto. Se leggi scorrendo il testo, per quest'ultimo passo usa un tocco o un tasto.

## Aspetto {#appearance}

Apri i comandi e tocca **Aspetto**. La pagina cambia mentre scegli, così giudichi sul testo che stai leggendo.

- **Carta** è per il giorno, **Notte** per le stanze buie. **Segui il sistema** passa dall'una all'altra insieme al dispositivo.
- **Testo** contiene il carattere, l'allineamento e la dimensione. **Serif** è Literata, **Sans** è Atkinson Hyperlegible e **Originale** tiene il carattere del libro.
- **Spazi** regola la distanza tra le righe e tra i paragrafi, e i margini.
- **Pagina** ti fa scegliere tra pagine e scorrimento, e che cosa dice la riga in fondo. Qui puoi anche aggiungere il titolo del capitolo, l'ora e, dove il dispositivo lo permette, la batteria.
- **Cambio pagina** regola le zone di tocco e, su Android, i tasti volume.

**Ripristina aspetto** rimette tutto com'era all'inizio.

Con **Scorrimento** ogni capitolo è un'unica pagina lunga. Quando arrivi in fondo, scorri ancora una volta per passare al successivo.

### Zone di tocco {#tap-zones}

**Avanti ovunque** è comodo quando tieni il dispositivo con una mano sola: quasi tutta la pagina va avanti, e i comandi si chiamano dalla striscia in alto.

{% include tap-zones.html %}

## Evidenziazioni e note {#highlights}

Seleziona un passaggio e accanto compare una piccola barra:

- **Evidenzia** {% include icon.html name="highlight" %} segna il passaggio
- **Aggiungi nota** {% include icon.html name="note" %} lo segna e apre una nota, che si salva da sola mentre scrivi
- **Esporta citazione** {% include icon.html name="export-quote" %} lo segna e porta quel passaggio fuori da minima, come [singola citazione](#quotes)

Tocca un'evidenziazione per riavere la barra, con **Modifica nota** e **Rimuovi** {% include icon.html name="trash" %}. Se ne rimuovi una per sbaglio, **Annulla** resta sullo schermo per qualche secondo.

Se evidenzi un passaggio che si sovrappone a un altro, o lo tocca, minima li unisce in un'unica evidenziazione e tiene entrambe le note.

### Un passaggio che continua nella pagina dopo {#across-pages}

Trascina la fine della selezione sull'ultima parola della pagina e tienila lì per circa un secondo. La pagina si volta e la selezione continua. Per ogni pagina in più, allontanati dal bordo e tornaci. Funziona anche all'indietro, dalla prima parola. Una selezione non può uscire dal suo capitolo.

### Indice ed evidenziazioni insieme {#map}

**Indice** ed **Evidenziazioni** aprono la stessa mappa del libro. Elenca i capitoli, ciascuno con le tue evidenziazioni, e mostra dove sei. In alto scegli **Tutto**, **Capitoli** o **Evidenziazioni**.

Tocca un capitolo o un'evidenziazione per andarci. Tieni premuta un'evidenziazione per modificarne la nota o eliminarla.

## Esportazione e Obsidian {#export}

Puoi esportare da due punti: la freccia {% include icon.html name="export" %} in alto nella mappa del libro, oppure **Esporta…** nel menu di una copertina.

Obsidian non è necessario. Su un computer, **Esporta Markdown…** salva una nota dove vuoi tu. Su telefono e tablet, **Condividi nota…** la manda a un'altra app.

### Collegare il vault {#vault}

Se usi Obsidian, apri **Impostazioni** e scegli la **Cartella del vault**. Lo fai una volta sola per dispositivo. Sotto trovi tre menu, **Nota del libro**, **Mappa del libro** e **Citazioni**, dove indichi in quale cartella del vault va ogni esportazione. Mentre scrivi, minima ti suggerisce le cartelle che hai già.

Su Android il vault deve stare dentro una cartella: il sistema non permette di scegliere la memoria intera, e nemmeno `Download`. Su iPhone e iPad, se il vault è in iCloud Drive, tienilo scaricato. minima non vede una nota che è solo online, e potrebbe crearne una seconda.

### La nota del libro {#book-note}

**Salva nel vault** crea una nota per ogni libro, con evidenziazioni e note nell'ordine dei capitoli. Se esporti di nuovo, minima aggiorna la stessa nota, anche se l'hai rinominata o spostata in un'altra cartella dentro quella delle note.

Nella nota scrivi quello che vuoi, fuori dalla parte che comincia con `minima-begin` e finisce con `minima-end`. Quella parte viene riscritta a ogni esportazione. Se l'hai modificata a mano, minima si ferma e lascia la nota com'è: sposta fuori il tuo testo ed esporta di nuovo.

### La mappa del libro in Obsidian {#canvas}

**Esporta mappa** crea un canvas di Obsidian con il libro al centro, i capitoli attorno e le tue evidenziazioni accanto ai capitoli. Prima della prima volta scegli una **Cartella dei canvas** in **Impostazioni**, alla voce **Mappa del libro**.

Sposta le schede, colorale, aggiungi le tue: l'esportazione successiva conserva le modifiche e aggiunge le novità. Per ripartire da una disposizione pulita, elimina il canvas ed esporta ancora.

### Singole citazioni {#quotes}

**Esporta citazione** trasforma un passaggio in una piccola nota con autore e libro. Su un computer va nella **Cartella delle citazioni** del vault; se non hai un vault, minima ti chiede dove salvarla. Su telefono e tablet scegli tu l'app a cui mandarla. minima non aggiorna mai una citazione già esportata, quindi puoi modificarla come vuoi.

### Cambiare la forma delle note {#templates}

Ogni esportazione ha i suoi modelli, nel suo menu in **Impostazioni**. Sono testo semplice con dei segnaposto tra doppie graffe, come `{% raw %}{{title}}{% endraw %}` o `{% raw %}{{author}}{% endraw %}`, che minima riempie. L'elenco completo è sotto i campi. Se qualcosa va storto, **Ripristina predefiniti** rimette i modelli originali.

Una modifica al modello della nota vale per le note nuove. Una modifica al **Modello dell'evidenziazione** arriva anche alle note che hai già, la prossima volta che le esporti.

Questo modello scrive ogni passaggio come callout di Obsidian, con la tua nota al suo interno:

{% raw %}
```markdown
> [!quote] {{chapter}}
> {{highlight}}
{{#note}}
> > [!note] Nota
> > {{note}}
{{/note}}
```
{% endraw %}

Le righe tra `{% raw %}{{#note}}{% endraw %}` e `{% raw %}{{/note}}{% endraw %}` vengono saltate quando un'evidenziazione non ha una nota. Lascia ciascuno dei due da solo sulla sua riga.

### Tornare al libro da una nota {#links}

Aggiungi `{% raw %}{{minima_link}}{% endraw %}` al modello dell'evidenziazione o della citazione, e ogni passaggio avrà un link che apre minima proprio lì:

{% raw %}
```markdown
> {{highlight}}
> [Apri in minima]({{minima_link}})
```
{% endraw %}

Il link funziona su ogni dispositivo che ha il libro e le stesse evidenziazioni sincronizzate.

## Sincronizzazione {#sync}

La sincronizzazione è facoltativa ed è disattivata finché non la attivi. Usa uno spazio tuo, Dropbox o una cartella WebDAV come quelle di Nextcloud, quindi non c'è un account minima. Puoi usare un servizio alla volta.

Viaggiano i libri con i loro dettagli e le copertine, le evidenziazioni, le note e il punto a cui sei in ogni libro. Le impostazioni restano su ciascun dispositivo. L'[informativa sulla privacy]({{ '/it/privacy/' | relative_url }}) dice con precisione che cosa viene inviato.

### Attivarla {#sync-setup}

Apri **Impostazioni**, poi **Sincronizzazione**, e scegli un servizio.

- **Dropbox**: tocca **Connetti**, accedi nel browser che si apre e torna in minima. minima vede solo la sua cartella, dentro `App`.
- **WebDAV**: scrivi l'indirizzo della cartella, che deve cominciare con `https://`, poi nome utente e password, oppure un token. Usa una cartella che tieni solo per minima.

Fai lo stesso sugli altri dispositivi, con lo stesso servizio.

Non toccare i file di quella cartella e non aggiungerci libri a mano, perché minima non li vedrebbe. Importali dall'app.

### Sincronizzare {#sync-now}

Tocca la nuvola {% include icon.html name="sync" %} nella libreria o sopra la pagina. minima non sincronizza da sola: lo fa quando tocchi la nuvola, e intanto puoi continuare a leggere. Una spunta nella nuvola vuol dire che ha finito, due frecce che sta lavorando, un punto esclamativo che ha bisogno di te.

La riga sotto il nome minima dice la stessa cosa a parole. Toccala per i dettagli.

Una buona abitudine è sincronizzare quando smetti su un dispositivo e prima di cominciare su un altro. Se altrove sei andato più avanti, quando apri il libro minima ti chiede da dove continuare.

### Quando minima ti chiede di scegliere {#sync-choices}

Se modifichi la stessa evidenziazione, o i dettagli dello stesso libro, su due dispositivi prima di sincronizzare, minima tiene entrambe le versioni e aspetta. Lo dice la riga sotto il nome, per esempio **Una scelta in attesa**. Toccala, confronta le versioni e scegline una.

### Liberare spazio nel cloud {#cloud}

Quando rimuovi un libro dalla libreria il suo file resta nel cloud, così puoi ancora ripristinarlo. Per eliminarlo davvero apri **Impostazioni**, **Sincronizzazione**, **Libri nel cloud** e tocca **Elimina per sempre** accanto al libro rimosso.

Nella stessa pagina, **Ricomincia da questo dispositivo** ricrea il cloud con i soli libri che hai qui. Serve quando qualcosa è andato davvero storto. Prima aggiorna minima su tutti i dispositivi, e leggi che cosa perderai prima di confermare.

### Smettere di sincronizzare {#sync-stop}

In **Sincronizzazione** tocca il servizio che usi e poi **Disconnetti**. Libri e note restano sul dispositivo, e dal cloud non viene eliminato nulla.

## Schermi e-ink {#eink}

Se leggi su un dispositivo con carta elettronica, apri **Impostazioni** e attiva **Modalità e-ink**. minima usa allora bianco e nero puri, toglie le animazioni e volta sempre pagina invece di scorrere. **Notte** diventa bianco su nero. Su Android i tasti volume voltano pagina fin da subito; puoi cambiarlo in **Aspetto**, alla voce **Cambio pagina**.

Devi attivarla tu, perché i dispositivi non dicono alle app che tipo di schermo hanno.

## Tastiera {#keyboard}

| Tasto | Che cosa fa |
| --- | --- |
| <kbd>→</kbd> <kbd>Pag giù</kbd> <kbd>Spazio</kbd> | Pagina successiva |
| <kbd>←</kbd> <kbd>Pag su</kbd> <kbd>Maiusc</kbd> + <kbd>Spazio</kbd> | Pagina precedente |
| <kbd>↓</kbd> <kbd>↑</kbd> | Muove il testo di qualche riga, con **Scorrimento** |
| <kbd>Invio</kbd> | Mostra o nasconde i comandi |
| <kbd>Esc</kbd> | Chiude ciò che è aperto, o mostra i comandi |
| <kbd>H</kbd> | Evidenzia il passaggio selezionato |
| <kbd>N</kbd> | Scrive una nota sul passaggio selezionato o sull'evidenziazione |
| <kbd>E</kbd> | Esporta come citazione il passaggio selezionato o l'evidenziazione |
| <kbd>Maiusc</kbd> + <kbd>F10</kbd> | Nella libreria, apre il menu del libro selezionato |

Nei libri scritti da destra a sinistra le frecce si scambiano.

## Se qualcosa non funziona {#problems}

### Un libro non si importa {#problem-import}

Probabilmente è protetto da DRM, come molti libri delle librerie online, oppure non è un EPUB. minima non apre i PDF né i file per Kindle.

### Un libro ha la nuvola e non si scarica {#problem-download}

Per prima cosa controlla la connessione. Se minima dice che il libro non si può ancora scaricare, il suo file non è arrivato nel cloud: apri minima sul dispositivo che ha il libro e sincronizza da lì.

### Le evidenziazioni non sono sull'altro dispositivo {#problem-highlights}

Tocca la nuvola sul dispositivo dove le hai fatte, aspetta la spunta, poi toccala sull'altro. Se hai importato il libro separatamente sui due dispositivi, i file possono essere diversi e per minima sono due libri. Sincronizza entrambi, poi usa **Unisci con l'altra copia**.

### minima mi chiede di accedere di nuovo {#problem-sign-in}

Succede quando cambi la password o togli l'accesso a minima. Apri **Impostazioni**, **Sincronizzazione**, e scegli **Accedi di nuovo**. Libri e note sono ancora sul dispositivo.

### L'esportazione dice che due note risultano di questo libro {#problem-two-notes}

Nel vault ci sono due note dello stesso libro, forse perché ne hai duplicata una. Tieni quella che vuoi, elimina l'altra o spostala fuori dalla cartella delle note, ed esporta di nuovo.

### Altro {#contact}

Scrivi a [{{ site.email }}](mailto:{{ site.email }}). Aiuta sapere che cosa stavi facendo, che cosa è successo, che cosa ti aspettavi e quale dispositivo usi.
