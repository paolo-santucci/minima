<!--
This Source Code Form is subject to the terms of the Mozilla Public
License, v. 2.0. If a copy of the MPL was not distributed with this
file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->
<script lang="ts">
  import { remainingMinutes } from './lib/reading-time';
  const minutes = remainingMinutes(1800);
</script>
<main class="reader" aria-label="Minima design preview">
  <article>
    <p>A book opens a small space in the day. Here, the noise of the world gives way to words, and words give way to thought.</p>
    <p>What stays with us is not always the entire story, but a sentence, a question, a fragment we carry into another day.</p>
    <p>This is a design preview of Minima, not an imported book.</p>
  </article>
  <footer>{minutes} min left in chapter</footer>
</main>
