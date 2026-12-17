# Fitts's law

**Kind:** copyrighted paper, notes only · **Supports:** tap zones (UX-012), touch targets (UX-014)

> Paul M. Fitts. "The information capacity of the human motor system in
> controlling the amplitude of movement". *Journal of Experimental
> Psychology* 47(6), June 1954, pp. 381–391.
> [PubMed 13174710](https://pubmed.ncbi.nlm.nih.gov/13174710)

> I. Scott MacKenzie, "Fitts' law as a research and design tool in
> human-computer interaction", *Human-Computer Interaction* 7, 1992,
> pp. 91–139. [doi:10.1207/s15327051hci0701_3](https://doi.org/10.1207/s15327051hci0701_3)

Citations verified 2026-12-15 for Stesura against PubMed and the DOI, reused
here.

## Key ideas, in our words

- Time to hit a target grows with its **distance** and shrinks with its
  **size**, logarithmically: `MT = a + b · log2(D / W + 1)`.
- Doubling a target's size saves as much as halving its distance.
- Screen edges are effectively infinite targets for a pointer; for a thumb,
  the reachable zone of a held phone matters more.

## What it means for minima

- Page-turn zones are big: a whole vertical strip at each edge, and in the
  "tap anywhere forward" preset almost the whole page.
- The most frequent action (next page) gets the biggest zone; the least
  frequent in the reading view (open controls) gets the centre.
- Controls are at least 48 × 48 CSS px (UX-014) with gaps between them, and the
  toolbar sits at the bottom, within thumb reach on a phone.
- The status line is a target too: it spans the full width of the bottom edge.
