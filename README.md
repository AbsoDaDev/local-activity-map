# AbsoExplore

See what there is to do around you, on a map and in a list. Starting with London: https://absoexplore.com

This is a personal, non-commercial project in development.

## What it does

- **Places:** clubs, bars, live venues, theatres, museums, attractions, food and markets, sorted by distance or price.
- **Events:** gigs, club nights, festivals and exhibitions, with limited-time ones first and links to the seller for tickets.
- **Volunteer:** nearby charities and community groups, and links to sites with current openings.
- **Front page:** spin for a random day out, pick a mood, or see what starts soon.
- **Plan my day:** a timed route that fits your budget, opening hours and walking distance. "With kids" picks family things by event name, so it can miss some.

Events need an API key. Everything else works without one.

## Run it

Needs Node.js 22.9 to 24. There is nothing to install.

1. For events, copy `.env.example` to `.env` and add a Ticketmaster key, a Skiddle key, or both.
2. Run `npm start` and open http://localhost:3000.

Run the tests with `npm test`.

## Put it online

`render.yaml` sets up a free [Render](https://render.com) site: choose New, then Blueprint, and pick this repository.
Add event keys under the service's Environment settings, never in the code.
Free sites sleep after 15 quiet minutes and take about a minute to wake.

## Data

- Postcodes: [Postcodes.io](https://postcodes.io). Contains Ordnance Survey data © Crown copyright and database right,
  Royal Mail data © Royal Mail copyright and database right, and National Statistics data © Crown copyright and database right.
- Places and place search: [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors, through [Photon](https://photon.komoot.io/) and the
  Overpass service run by [Private.coffee](https://overpass.private.coffee/).
- Events: Ticketmaster and Skiddle.
- Exchange rates: Frankfurter.
- Place photos: Wikimedia Commons, each credited to its photographer with its licence. Event pictures: the ticket seller.

Places and area names within 25 km of central London are saved in `data/london.json.gz`, so they load without a live service.
Run `npm run update-places` every few months to refresh them. It also tests every website link and removes the dead ones, which takes several minutes. That file is OpenStreetMap data under the
[ODbL](https://opendatacommons.org/licenses/odbl/).

Prices marked "about" are typical UK amounts set in `TYPICAL_GBP` in `sources.js`, not real quotes.
The public OpenStreetMap servers are for light use, so a busy public launch needs a hosted provider.
