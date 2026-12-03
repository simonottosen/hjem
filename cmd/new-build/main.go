// Command new-build measures whether a newly built house sells above its
// comparable neighbours, by more than the comps estimate already allows for,
// and if so for how many years.
//
//	go run ./cmd/new-build -cache sold.json
//
// The question comes from the condition step. A home with no condition answer
// is valued at its comps' benchmark, which treats a house finished last year
// like any house of its size nearby. The wish is for a new house to default
// toward the top of its area, "Som ny", and to drift back to the middle year
// by year unless the owner says otherwise. That is a default given to every
// young house nobody has rated, so it has to be measured, not assumed: the
// comps already weight build year (ageSigma, 20 years), and if neighbours of a
// similar age carry the premium, a default on top would count it twice.
//
// So this replays the benchmark for every house sale in a set of postcodes
// with much recent building and asks, by the age of the house when it sold,
// how far above the benchmark it went. Hjem's own database holds far too few
// young houses for that (27 aged five or less), so the sales come from Boliga's
// sold list for each postcode, which needs no key, fetched once and kept in the
// cache file so that a second run fetches nothing.
//
// The postcodes, fixed before anything was fetched (3 December 2026), are
// suburbs and towns with whole districts built since 2010:
//
//	2635 Ishøj       2640 Hedehusene  2670 Greve       2765 Smørum
//	3400 Hillerød    3660 Stenløse    4000 Roskilde    4130 Viby Sj.
//	5260 Odense S    6000 Kolding     7100 Vejle       8250 Egå
//	8355 Solbjerg    8361 Hasselager  8520 Lystrup     8700 Horsens
//	9210 Aalborg SØ  9230 Svenstrup J
//
// Each sale is held against ComputeCompsBenchmark as of its own date, over
// the same postcode's house sales from 2010 on with the sale itself left out,
// and the gap is the log of its price per m² over the benchmark, bounded at
// MaxOwnGap as the estimate bounds a home's own gap. A sale whose build year
// is after the year it sold is not used as a comp: the build year on the row
// is today's building, so that sale was of the house that stood there before,
// or of the bare plot. Those sales are reported apart, as a check that the
// method sees what it should; their gap ought to be clearly negative.
//
// The rule, also fixed before the fetch: an age bucket gets a default
// condition only if its mean gap is at least +0.03 and its 95 % confidence
// interval excludes 0. The default is then the answer, 5 "Som ny" or 4 "God",
// whose condition step at the median comps spread is nearest the measured
// gap. If even ages 0–3 fail, the conclusion is no default: the age kernel
// already prices new houses.
package main

func main() {}
