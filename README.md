# The minima website

The site of [minima](https://github.com/paolo-santucci/minima), in English and Italian. This branch holds only the site and shares no history with `main`: do not merge one into the other.

## Publish

In the repository, open Settings → Pages, choose **Deploy from a branch**, then the branch `minima-website` and the folder `/ (root)`. Every push to this branch then updates the site.

The domain is in `CNAME`, which GitHub writes from Settings → Pages. If it changes, change `url` in `_config.yml` too; without a custom domain the site lives under `/minima`, so set `baseurl: /minima` as well.

| Page | English | Italian |
| --- | --- | --- |
| Home | <https://minima.paolosantucci.com/> | <https://minima.paolosantucci.com/it/> |
| Privacy | <https://minima.paolosantucci.com/privacy/> | <https://minima.paolosantucci.com/it/privacy/> |
| Manual | <https://minima.paolosantucci.com/help/> | <https://minima.paolosantucci.com/it/manuale/> |
| Testers | <https://minima.paolosantucci.com/testers/> | <https://minima.paolosantucci.com/it/testers/> |

## Change

- **Texts of the home page:** `_data/en.yml` and `_data/it.yml`, with the same keys in both.
- **Privacy policy:** `privacy.md` and `it/privacy.md`. Update both, with their date, whenever the app changes what it stores or sends.
- **Manual:** `help.md` and `it/help.md`, with the same sections and ids in both. The names in bold are the labels of the app, from the string catalogs on `main` (`src/lib/*strings.ts`): update both pages when a function or a label changes.
- **Store links, address, contact email:** `_config.yml`. The store links and the Linux beta appear once their addresses are set.
- **Testers page:** texts in `_data/`, addresses of the tests in `_config.yml`. Until a test has its address, its button opens an email.
- **Feedback button:** `{% include feedback.html %}` puts it in any page, in the page's language.
- **Ko-fi link:** `support_url` in `_config.yml`, for the home page and the footer. A plain link: nothing loads from Ko-fi until someone opens it.
- **Theme:** `_layouts/`, `_includes/` and `assets/`. Colours and type follow `docs/canon/ui-design-bible.md` on `main`.

## Preview

    bundle install
    bundle exec jekyll serve      # http://127.0.0.1:4000/

    bundle exec jekyll build && bundle exec ruby test/site_test.rb

## License

[MPL-2.0](LICENSE). The Literata typeface is under the SIL Open Font License 1.1 (`assets/fonts/Literata-OFL.txt`).
