# NomadFinds-Finance

A small web app for a luxury resale business between Europe and Egypt: profit per item in EUR and EGP, tax free
refunds, and where the money received in Egypt goes (installments, card repayments, other spending).

Records stay on the phone, or, once two phones are connected in Settings, also in a separate **private** repository.
This repository holds only the app: never commit a backup, a setup file or real figures here.

## Put it on an iPhone
1. In this repository: Settings > Pages > Deploy from a branch > `main`, folder `/ (root)`.
2. Open the address it shows in Safari, tap Share, then Add to Home Screen.

Plain HTML, CSS and JavaScript, no build step. Rates: [Rates By Exchange Rate API](https://www.exchangerate-api.com),
with [Currency-API](https://github.com/fawazahmed0/exchange-api) as backup.
