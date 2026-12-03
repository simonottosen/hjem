// Command repeat-sales measures how much of a home's premium or discount at
// one sale is still there at its next sale.
//
//	go run ./cmd/repeat-sales -db copy.db -cache histories.json
//
// The page shows two estimates that disagree about this by construction.
// "Sammenlignelige salg" values a home from its neighbours alone, as if what
// the home itself sold for carried no information. "Simpel m²-pris" indexes
// the home's own purchase price, as if the gap to its neighbours on that day
// were permanent. The adjusted estimate lies between them, at a weight k on
// the home's own gap, and k is not something to choose: it is the slope of the
// later sale's gap on the earlier sale's gap, over homes that sold twice.
//
// Hjem cannot measure that from its own database. Boliga's street list holds
// one sale per home, the latest, so no address in the database has two. A
// home's earlier sales are on its own Boliga record, one request per home,
// which is too slow for a lookup and fine for a sample. This command fetches
// those records for homes the database already holds, keeps them in the cache
// file so that a second run fetches nothing, and reports the slope.
//
// Each pair is replayed as the lookup would have seen it on the day of the
// later sale: the home's earlier sale at index 0, every neighbour's latest
// sale before that day, through FormatLookupResponse for the same filtering
// and yearly means the server uses. The benchmark at each of the two dates is
// ComputeCompsBenchmark, the one the page's estimate is built on.
//
// What tempers the result:
//
//   - A home's size, rooms and build year are today's, at both sales. A home
//     extended between them shows a jump in price per m² that is not there.
//
//   - Neighbours whose record was not fetched carry only their latest sale, so
//     the years before it are thinner here than they were at the time. The
//     report therefore gives the slope by the period of the later sale too,
//     and the pairs from 2010 on are the ones to read the weight from.
//
//   - Condition is in no register. The fall of the slope from short intervals
//     to long ones is read as condition turning over while location stays,
//     which makes it an upper bound: a neighbourhood that changes character
//     looks the same from here.
//
//   - The sample is whatever the database holds, a handful of neighbourhoods.
//     The standard errors printed are for those homes, not for Denmark.
package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"log"
	"math"
	"net/http"
	"os"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"

	hjem "github.com/tpanum/hjem"
	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
)

const boligaRecordURL = "https://api.boliga.dk/api/v2/bbrinfo/bbr"

// recordGap holds the record requests apart. Boliga allows a home's record
// far less often than a street list. Its headers state the same five requests
// per eleven seconds, but that is not what it enforces: at the street pacing
// hjem.DefaultClient keeps, and still at one request every six seconds, about
// every sixth was refused, which puts the real allowance near seven a minute.
const recordGap = 9 * time.Second

// recentFrom is the first year of a later sale that the report counts as
// recent.
const recentFrom = 2010

// history is the part of a home's Boliga record this command reads, as kept in
// the cache file.
type history struct {
	Sales       []histSale `json:"sales"`
	RebuildYear int        `json:"rebuild_year"`
}

type histSale struct {
	Date  time.Time `json:"date"`
	Price int       `json:"price"`
}

func main() {
	dbFile := flag.String("db", "", "SQLite database to read; point this at a copy, since opening it runs GORM's migrations")
	cacheFile := flag.String("cache", "", "JSON file the fetched Boliga records are kept in, keyed by the address ids of -db")
	n := flag.Int("n", 400, "how many homes to have records for; homes already in -cache count")
	radius := flag.Int("radius", 500, "neighbour radius in metres")
	filter := flag.Int("filter", 1, "outlier filter strength, as the frontend sends it")
	flag.Parse()
	if *dbFile == "" || *cacheFile == "" {
		flag.Usage()
		os.Exit(2)
	}

	db, err := gorm.Open(sqlite.Open(*dbFile), &gorm.Config{})
	if err != nil {
		fatal("cannot open %s: %v", *dbFile, err)
	}
	if err := db.AutoMigrate(&hjem.Address{}, &hjem.Sale{}); err != nil {
		fatal("cannot migrate %s: %v", *dbFile, err)
	}
	var addrs []*hjem.Address
	var sales []hjem.Sale
	if err := db.Order("id").Find(&addrs).Error; err != nil {
		fatal("cannot read addresses: %v", err)
	}
	if err := db.Find(&sales).Error; err != nil {
		fatal("cannot read sales: %v", err)
	}
	stored := map[uint][]hjem.Sale{}
	for _, s := range sales {
		stored[s.AddrID] = append(stored[s.AddrID], s)
	}

	cache := map[uint]history{}
	if b, err := os.ReadFile(*cacheFile); err == nil {
		if err := json.Unmarshal(b, &cache); err != nil {
			fatal("cannot read %s: %v", *cacheFile, err)
		}
	}

	// Homes with a sale and a size are the ones a lookup can value, so they
	// are the ones worth a request. Taken evenly across the database, which
	// is ordered by when a lookup first saw an address: the first n would be
	// the first neighbourhood anyone searched and nothing else.
	var valued []*hjem.Address
	for _, a := range addrs {
		if len(stored[a.ID]) > 0 && a.BoligaBuildingSize > 0 {
			valued = append(valued, a)
		}
	}
	want := valued
	if *n < len(valued) {
		want = nil
		for i := 0; i < *n; i++ {
			want = append(want, valued[i*len(valued)/(*n)])
		}
	}
	fetch(want, cache, *cacheFile)

	// FormatLookupResponse logs a line or two per call for an operator
	// watching one lookup.
	log.SetOutput(io.Discard)

	// Every home with a record is valued, not only this run's: the cache may
	// hold more from a run that asked for others.
	var pairs []pair
	for _, subject := range valued {
		h := cache[subject.ID].Sales
		for i := 0; i+1 < len(h); i++ {
			if p, ok := replay(subject, addrs, stored, cache, h[i], h[i+1], float64(*radius)/1000, *filter); ok {
				p.rebuilt = between(cache[subject.ID].RebuildYear, h[i].Date, h[i+1].Date)
				pairs = append(pairs, p)
			}
		}
	}
	report(len(want), cache, pairs)
}

func fatal(format string, args ...any) {
	fmt.Fprintf(os.Stderr, format+"\n", args...)
	os.Exit(1)
}

// fetch fills the cache for the homes it lacks. A record is asked for by the
// guid Boliga gives each home in its street list, which the database does not
// keep, so the streets of the missing homes are listed again first.
func fetch(want []*hjem.Address, cache map[uint]history, cacheFile string) {
	var missing []*hjem.Address
	for _, a := range want {
		if _, ok := cache[a.ID]; !ok {
			missing = append(missing, a)
		}
	}
	if len(missing) == 0 {
		return
	}

	guids := map[string]string{} // normalised short address + postcode → guid
	seen := map[hjem.BoligaPropertyRequest]bool{}
	for _, a := range missing {
		task := streetTask(a)
		if seen[task] {
			continue
		}
		seen[task] = true
		items, err := task.Fetch()
		if err != nil {
			fmt.Fprintf(os.Stderr, "street %s %d: %v\n", task.StreetName, task.ZipCode, err)
			continue
		}
		for _, it := range items {
			guids[normalize(it.Addr)+"|"+strconv.Itoa(task.ZipCode)] = it.Guid
		}
	}
	fmt.Fprintf(os.Stderr, "listed %d streets; fetching %d records\n", len(seen), len(missing))

	for i, a := range missing {
		guid := guids[normalize(a.Short())+"|"+a.PostalCode]
		if guid == "" {
			continue
		}
		if i > 0 {
			time.Sleep(recordGap)
		}
		h, err := fetchRecord(guid)
		if err != nil {
			fmt.Fprintf(os.Stderr, "%s: %v\n", a.Short(), err)
			continue
		}
		cache[a.ID] = h
		// Saved as it goes, so that a run cut short keeps what it paid for.
		if i%20 == 19 || i == len(missing)-1 {
			save(cache, cacheFile)
			fmt.Fprintf(os.Stderr, "  %d/%d\n", i+1, len(missing))
		}
	}
	save(cache, cacheFile)
}

func save(cache map[uint]history, file string) {
	b, err := json.Marshal(cache)
	if err == nil {
		err = os.WriteFile(file, b, 0o644)
	}
	if err != nil {
		fatal("cannot write %s: %v", file, err)
	}
}

func streetTask(a *hjem.Address) hjem.BoligaPropertyRequest {
	mun, _ := strconv.Atoi(a.MunicipalityCode)
	zip, _ := strconv.Atoi(a.PostalCode)
	return hjem.BoligaPropertyRequest{StreetName: a.StreetName, ZipCode: zip, MunicipalityID: mun}
}

var spaces = regexp.MustCompile(`\s+`)

// normalize is normalizeAddr in boliga.go, which is unexported: the form in
// which Boliga's spelling of an address and ours are compared.
func normalize(s string) string {
	s = strings.TrimRight(strings.ToLower(strings.TrimSpace(s)), ".")
	s = strings.ReplaceAll(s, ",", ", ")
	return spaces.ReplaceAllString(s, " ")
}

// fetchRecord reads one home's sales from its Boliga record. Only ordinary
// sales are kept, as the lookup keeps only "Alm. Salg": a price agreed within a
// family says nothing about the home. The sale's date is recalculationDate,
// the day of the agreement, which is the date the street list reports;
// deedIssueDate is the registration months later.
//
// Through hjem.DefaultClient, so these requests wait their turn in the pacing
// Hjem already keeps towards Boliga.
func fetchRecord(guid string) (history, error) {
	resp, err := hjem.DefaultClient.Get(boligaRecordURL + "?id=" + guid)
	if err != nil {
		return history{}, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return history{}, fmt.Errorf("status %d", resp.StatusCode)
	}
	var body struct {
		SalesInfos []struct {
			IsSalesValid      bool    `json:"isSalesValid"`
			HandoverCode      string  `json:"handoverCode"`
			Price             float64 `json:"price"`
			RecalculationDate string  `json:"recalculationDate"`
		} `json:"salesInfos"`
		BuildingInfo struct {
			LatestRebuildYear int `json:"latesstRebuildYear"`
		} `json:"buildingInfo"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&body); err != nil {
		return history{}, err
	}
	h := history{Sales: []histSale{}, RebuildYear: body.BuildingInfo.LatestRebuildYear}
	for _, s := range body.SalesInfos {
		when, err := time.Parse("2006-01-02T15:04:05", s.RecalculationDate)
		if err != nil || !s.IsSalesValid || s.HandoverCode != "1" || s.Price <= 0 {
			continue
		}
		h.Sales = append(h.Sales, histSale{Date: when, Price: int(s.Price)})
	}
	sort.Slice(h.Sales, func(i, j int) bool { return h.Sales[i].Date.Before(h.Sales[j].Date) })
	return h, nil
}

// pair is one home's two consecutive sales, each held against the neighbours.
type pair struct {
	kind         hjem.PropertyType
	years        float64 // between the two sales
	laterYear    int     // of the later sale
	gapA, gapB   float64 // log of price per m² over the benchmark, earlier and later
	spread       float64 // the comps' log spread at the later sale
	benchmarkB   float64 // what the neighbours alone say the later sale should be, kr
	actualB      float64
	rebuilt      bool // BBR's rebuild year falls between the sales
	subjectAddrs uint // the home, for splitting the sample in two
}

// replay values a home on the day of its later sale, as a lookup that day
// would have: its earlier sale is the one known, and each neighbour shows the
// latest sale it had by then.
func replay(subject *hjem.Address, all []*hjem.Address, stored map[uint][]hjem.Sale, cache map[uint]history, a, b histSale, radiusKm float64, filter int) (pair, bool) {
	addrs := []*hjem.Address{subject}
	sales := [][]hjem.Sale{{{AddrID: subject.ID, AmountDKK: a.Price, Date: a.Date}}}
	for _, nb := range all {
		if nb.ID == subject.ID || distanceKm(subject, nb) > radiusKm {
			continue
		}
		if s, ok := latestBefore(nb.ID, stored, cache, b.Date); ok {
			addrs = append(addrs, nb)
			sales = append(sales, []hjem.Sale{s})
		}
	}

	addrs, sales = hjem.FilterAddressesByProperty(subject.BoligaPropertyKind, addrs, sales)
	resp, _ := hjem.FormatLookupResponse(addrs, nil, sales, filter)
	if resp == nil || len(resp.Addrs) == 0 {
		return pair{}, false
	}
	primary := resp.Addrs[resp.PrimaryIndex]
	thenB := hjem.ComputeCompsBenchmark(primary, resp.Addrs, resp.Sales, resp.SquareMeters.Global, a.Date)
	nowB := hjem.ComputeCompsBenchmark(primary, resp.Addrs, resp.Sales, resp.SquareMeters.Global, b.Date)
	if thenB == nil || nowB == nil {
		return pair{}, false
	}

	size := float64(subject.BoligaBuildingSize)
	return pair{
		kind:         subject.PropertyKind(),
		years:        b.Date.Sub(a.Date).Hours() / (24 * 365.25),
		laterYear:    b.Date.Year(),
		gapA:         math.Log(float64(a.Price) / size / thenB.SqmPrice),
		gapB:         math.Log(float64(b.Price) / size / nowB.SqmPrice),
		spread:       nowB.LogSpread,
		benchmarkB:   nowB.SqmPrice * size,
		actualB:      float64(b.Price),
		subjectAddrs: subject.ID,
	}, true
}

// latestBefore is the sale the street list would have shown for an address on
// the cutoff day. From its fetched record when there is one, because the
// database holds only the sale that is latest today, which for a home sold
// again since is after the cutoff and hides the one before it.
func latestBefore(id uint, stored map[uint][]hjem.Sale, cache map[uint]history, cutoff time.Time) (hjem.Sale, bool) {
	var best hjem.Sale
	var found bool
	if h, ok := cache[id]; ok {
		for _, s := range h.Sales {
			if s.Date.Before(cutoff) && (!found || s.Date.After(best.Date)) {
				best, found = hjem.Sale{AddrID: id, AmountDKK: s.Price, Date: s.Date}, true
			}
		}
		return best, found
	}
	for _, s := range stored[id] {
		if s.Date.Before(cutoff) && (!found || s.Date.After(best.Date)) {
			best, found = s, true
		}
	}
	return best, found
}

func between(year int, a, b time.Time) bool {
	return year > a.Year() && year <= b.Year()
}

// distanceKm is the backtest's: the coordinate columns are transposed, so they
// are read back swapped.
func distanceKm(a, b *hjem.Address) float64 {
	const earthRadiusKm = 6371.0
	lat1, lat2 := a.Longtitude, b.Longtitude
	dLat := (lat2 - lat1) * math.Pi / 180
	dLon := (b.Latitude - a.Latitude) * math.Pi / 180 * math.Cos((lat1+lat2)/2*math.Pi/180)
	return earthRadiusKm * math.Sqrt(dLat*dLat+dLon*dLon)
}

// clamp bounds a gap as the estimate does, so that the slope is measured on
// the gaps the estimate will be given.
func clamp(x float64) float64 {
	return math.Max(-hjem.MaxOwnGap, math.Min(hjem.MaxOwnGap, x))
}

// fit is a least-squares line of the later gap on the earlier one. Its
// standard error is clustered by home: a home sold four times gives three
// pairs that share whatever is odd about it, and counting them as three
// independent homes would make the slope look surer than it is.
type fit struct {
	n               int
	slope, se, icpt float64
}

func regress(pairs []pair) fit {
	f := fit{n: len(pairs)}
	if f.n < 3 {
		return f
	}
	var mx, my float64
	for _, p := range pairs {
		mx += clamp(p.gapA)
		my += clamp(p.gapB)
	}
	mx /= float64(f.n)
	my /= float64(f.n)
	var sxx, sxy float64
	for _, p := range pairs {
		dx := clamp(p.gapA) - mx
		sxx += dx * dx
		sxy += dx * (clamp(p.gapB) - my)
	}
	if sxx == 0 {
		return f
	}
	f.slope = sxy / sxx
	f.icpt = my - f.slope*mx
	score := map[uint]float64{}
	for _, p := range pairs {
		r := clamp(p.gapB) - f.icpt - f.slope*clamp(p.gapA)
		score[p.subjectAddrs] += (clamp(p.gapA) - mx) * r
	}
	var meat float64
	for _, s := range score {
		meat += s * s
	}
	f.se = math.Sqrt(meat) / sxx
	return f
}

func report(homes int, cache map[uint]history, pairs []pair) {
	var fetched, twice int
	for _, h := range cache {
		fetched++
		if len(h.Sales) >= 2 {
			twice++
		}
	}
	fmt.Printf("homes asked for: %d, records held: %d, with two or more ordinary sales: %d, pairs valued: %d\n\n", homes, fetched, twice, len(pairs))
	if len(pairs) < 3 {
		return
	}

	var sdA, sdB, spread float64
	for _, p := range pairs {
		sdA += clamp(p.gapA) * clamp(p.gapA)
		sdB += clamp(p.gapB) * clamp(p.gapB)
		spread += p.spread
	}
	fmt.Printf("gap to the neighbours, root mean square: earlier sale %.3f, later sale %.3f; comps' own log spread, mean: %.3f\n\n",
		math.Sqrt(sdA/float64(len(pairs))), math.Sqrt(sdB/float64(len(pairs))), spread/float64(len(pairs)))

	fmt.Printf("%-28s %5s %7s %7s %10s\n", "later gap on earlier gap", "n", "slope", "s.e.", "intercept")
	row := func(label string, ps []pair) {
		f := regress(ps)
		if f.n < 3 {
			fmt.Printf("%-28s %5d\n", label, f.n)
			return
		}
		fmt.Printf("%-28s %5d %7.2f %7.2f %+10.3f\n", label, f.n, f.slope, f.se, f.icpt)
	}
	row("all pairs", pairs)
	for _, b := range []struct {
		label  string
		lo, hi float64
	}{{"up to 4 years apart", 0, 4}, {"4 to 10 years apart", 4, 10}, {"10 years or more apart", 10, 1000}} {
		row(b.label, pick(pairs, func(p pair) bool { return p.years >= b.lo && p.years < b.hi }))
	}
	for _, k := range []hjem.PropertyType{hjem.PropertyHouse, hjem.PropertySharedHouse, hjem.PropertyApartment, hjem.PropertyVacation} {
		if ps := pick(pairs, func(p pair) bool { return p.kind == k }); len(ps) > 0 {
			row(hjem.PropertyToName[k], ps)
		}
	}
	// By when the later sale was. The further back, the fewer of the
	// neighbours' sales are on record and the less the benchmark is worth, and
	// a gap to a poor benchmark is a property of the benchmark that both sales
	// share. The recent pairs are the ones that resemble a lookup today.
	recent := pick(pairs, func(p pair) bool { return p.laterYear >= recentFrom })
	for _, b := range []struct {
		label  string
		lo, hi int
	}{{"later sale before 2010", 0, recentFrom}, {"later sale 2010 to 2014", recentFrom, 2015}, {"later sale 2015 to 2019", 2015, 2020}, {"later sale 2020 on", 2020, 9999}} {
		row(b.label, pick(pairs, func(p pair) bool { return p.laterYear >= b.lo && p.laterYear < b.hi }))
	}
	row("later sale 2010 on", recent)
	for _, k := range []hjem.PropertyType{hjem.PropertyHouse, hjem.PropertyApartment} {
		row("  of those, "+hjem.PropertyToName[k], pick(recent, func(p pair) bool { return p.kind == k }))
	}

	// The weight is fitted on one half of the homes and scored on the other,
	// both ways round, so that it is never scored on the pairs that chose it.
	scored := pairs
	header := func(label string) {
		fmt.Printf("\n%-28s %5s %8s %8s %8s %8s\n", label, "n", "median", "p75", "p90", "<=10%")
	}
	header("error on the later price")
	score := func(label string, weight func(p pair) float64) {
		var errs []float64
		var within int
		for _, p := range scored {
			predicted := p.benchmarkB * math.Exp(weight(p)*clamp(p.gapA))
			e := math.Abs(predicted-p.actualB) / p.actualB * 100
			errs = append(errs, e)
			if e <= 10 {
				within++
			}
		}
		sort.Float64s(errs)
		fmt.Printf("%-28s %5d %7.1f%% %7.1f%% %7.1f%% %7.0f%%\n", label, len(errs),
			percentile(errs, .5), percentile(errs, .75), percentile(errs, .9), float64(within)/float64(len(errs))*100)
	}
	half := func(odd bool) fit {
		return regress(pick(pairs, func(p pair) bool { return (p.subjectAddrs%2 == 1) == odd }))
	}
	odd, even := half(true), half(false)
	score("neighbours alone (k = 0)", func(pair) float64 { return 0 })
	score(fmt.Sprintf("fitted (k = %.2f / %.2f)", odd.slope, even.slope), func(p pair) float64 {
		if p.subjectAddrs%2 == 1 {
			return even.slope
		}
		return odd.slope
	})
	score(fmt.Sprintf("as the page has it (k = %.2f)", hjem.OwnGapWeight), func(pair) float64 { return hjem.OwnGapWeight })
	score("own price indexed (k = 1)", func(pair) float64 { return 1 })

	scored = recent
	header("the same, later sale 2010 on")
	for _, k := range []float64{0, 0.1, 0.2, 0.3, 0.5, 1} {
		score(fmt.Sprintf("k = %.1f", k), func(pair) float64 { return k })
	}

	// The one labelled sample of a change in condition there is: homes BBR
	// records as rebuilt between their two sales. It misses most renovations,
	// which are never reported, so it says how large a major one is and
	// nothing about how common they are.
	mean := func(ps []pair) float64 {
		var s float64
		for _, p := range ps {
			s += clamp(p.gapB) - clamp(p.gapA)
		}
		return s / float64(len(ps))
	}
	rebuilt := pick(pairs, func(p pair) bool { return p.rebuilt })
	rest := pick(pairs, func(p pair) bool { return !p.rebuilt })
	fmt.Printf("\nchange in gap between the sales, mean: rebuilt in between (n=%d) %+.3f, the rest (n=%d) %+.3f\n",
		len(rebuilt), meanOrZero(rebuilt, mean), len(rest), meanOrZero(rest, mean))
}

func meanOrZero(ps []pair, mean func([]pair) float64) float64 {
	if len(ps) == 0 {
		return 0
	}
	return mean(ps)
}

func pick(pairs []pair, keep func(pair) bool) []pair {
	var out []pair
	for _, p := range pairs {
		if keep(p) {
			out = append(out, p)
		}
	}
	return out
}

func percentile(sorted []float64, p float64) float64 {
	pos := p * float64(len(sorted)-1)
	lo := int(math.Floor(pos))
	hi := int(math.Ceil(pos))
	return sorted[lo] + (pos-float64(lo))*(sorted[hi]-sorted[lo])
}
