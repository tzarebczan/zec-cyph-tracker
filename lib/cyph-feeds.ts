/** CYPH's live order book and order flow. Off until there is a free source we
 *  may republish: the Webull bridge lost the data, Nasdaq refuses requests from
 *  Workers, and Cboe's terms do not allow it (see branch cyph-cboe-book for a
 *  working Cboe version). Turning this back on also needs the two API routes. */
export const CYPH_LIVE_FEEDS: boolean = false
