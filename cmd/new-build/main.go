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
//
// What tempers the result:
//
//   - Boliga's sold list holds one sale per address, the latest. A house sold
//     new in 2012 and again in 2021 is here only at nine years old, so the
//     young buckets hold the houses that have not been sold since. If owners
//     who bought new above the market resell sooner than the rest, the young
//     buckets lose exactly the sales that would have shown a premium.
//
//   - Size, rooms and build year are the house's today. A house extended
//     after its sale shows a lower price per m² than it sold at, and one
//     rebuilt shows as younger than it was; the second is what the check
//     group catches at its extreme.
//
//   - The benchmark is drawn from the whole postcode rather than the
//     lookup's radius. The distance weight and the thirty-comp cap keep it
//     local, but in a postcode where all the new houses stand in one district
//     their nearest comps are each other, which is what the age kernel would
//     do in a lookup too.
//
//   - The yearly price level the comps are adjusted by includes the sale being
//     valued, as the lookup's includes the searched home's. With a hundred or
//     more sales a year in most of these postcodes that moves the gap by a
//     percent of itself.
//
//   - New houses sell in batches from one developer, and a batch shares
//     whatever is odd about its plot, its standard and its comps. The interval
//     the rule reads is clustered by home, as asked, which with one sale per
//     address is the plain one; the report also gives it clustered by
//     postcode, a much coarser grouping, to show how much that matters.
//
//   - Found by the first run, not foreseen above: a sale in the year the house
//     was built is about half the time the plot or the shell, priced like the
//     sales of a house built after them. As subjects they make age 0 meaningless
//     here; as comps they carry the young houses' build year and so weigh most
//     in their benchmarks. The report therefore ends with a run whose comps
//     skip those sales too. It is labelled post hoc and the rule is not
//     applied to it.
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
	"sort"
	"strconv"
	"time"

	hjem "github.com/tpanum/hjem"
)

var postcodes = []int{
	2635, 2640, 2670, 2765, 3400, 3660, 4000, 4130, 5260,
	6000, 7100, 8250, 8355, 8361, 8520, 8700, 9210, 9230,
}

// fromYear is the first year of sale used, as comp or as subject.
const fromYear = 2010

// soldURL is Boliga's sold list. propertyType=1 is villa, the only kind
// measured: a default for new flats would be a different question with
// different comps. The page size is the largest the endpoint accepts. Its
// meta reports a maxPage that is only the pager's window of ten pages around
// the current one; totalPages is the real end, and pages past maxPage answer.
const soldURL = "https://api.boliga.dk/api/v2/sold/search/results?searchTab=1&propertyType=1&pagesize=500&salesDateMin=%d&zipcodeFrom=%d&zipcodeTo=%d&page=%d"

// The condition step as comps.go has it, where these are unexported. If they
// change there, this command measures against the old ones.
const (
	conditionWeight = 0.5
	minSpread       = 0.08
	maxSpread       = 0.25
)

var conditionZ = map[int]float64{4: 0.861, 5: 1.755}
var answerName = map[int]string{4: "God", 5: "Som ny"}

// The pass rule from the doc comment.
const (
	minGap = 0.03
	z95    = 1.96
)

// row is the part of a sold-list row this command reads, as kept in the cache
// file. Dates stay as Boliga sends them, decoded as boliga.go decodes them.
type row struct {
	Address   string    `json:"address"`
	Price     int       `json:"price"`
	SoldDate  time.Time `json:"soldDate"`
	SaleType  string    `json:"saleType"`
	Rooms     float64   `json:"rooms"`
	Size      int       `json:"size"`
	BuildYear int       `json:"buildYear"`
	Latitude  float64   `json:"latitude"`
	Longitude float64   `json:"longitude"`
}

func main() {
	cacheFile := flag.String("cache", "", "JSON file the fetched sold lists are kept in, keyed by postcode")
	filter := flag.Int("filter", 1, "outlier filter strength, as the frontend sends it")
	flag.Parse()
	if *cacheFile == "" {
		flag.Usage()
		os.Exit(2)
	}

	cache := map[int][]row{}
	if b, err := os.ReadFile(*cacheFile); err == nil {
		if err := json.Unmarshal(b, &cache); err != nil {
			fatal("cannot read %s: %v", *cacheFile, err)
		}
	}
	for _, pc := range postcodes {
		if _, ok := cache[pc]; ok {
			continue
		}
		rows, err := fetchPostcode(pc)
		if err != nil {
			// Not kept, so that the next run asks again.
			fmt.Fprintf(os.Stderr, "%d: %v\n", pc, err)
			continue
		}
		cache[pc] = rows
		save(cache, *cacheFile)
		fmt.Fprintf(os.Stderr, "%d: %d rows\n", pc, len(rows))
	}

	// SalesStatistics logs nothing today, but the lookup path it belongs to
	// logs per call for an operator watching one lookup.
	log.SetOutput(io.Discard)

	run := func(minCompAge int) ([]valued, int) {
		var all []valued
		rowsUsed := 0
		for _, pc := range postcodes {
			v, n := valuePostcode(pc, cache[pc], *filter, minCompAge)
			all = append(all, v...)
			rowsUsed += n
		}
		return all, rowsUsed
	}
	all, rowsUsed := run(0)
	var fetched int
	for _, pc := range postcodes {
		fetched += len(cache[pc])
	}
	fmt.Printf("postcodes: %d, rows fetched: %d, ordinary house sales %d on with a size: %d, valued against a benchmark: %d\n",
		len(postcodes), fetched, fromYear, rowsUsed, len(all))
	ageZeroShape(all)

	fmt.Println("\n=== as fixed before the fetch: comps skip sales of a house built after the year of sale ===")
	report(all, true)

	// Not part of the pre-registration, added after the first run showed age
	// 0 to be two populations (ageZeroShape). A sale in the year the house was
	// finished is, about half the time, the plot or the shell sold before the
	// house stood, at the price level of the built-after-sale group. Those
	// sales carry the build year of the young houses, so the age kernel gives
	// them the most weight in exactly the benchmarks this measures, pulling
	// them down and every young house's gap up. Here comps also skip the
	// sales in the build year. The rule is not applied to it: it is how far
	// the fixed run can be trusted, not a second chance to pass.
	variant, _ := run(1)
	fmt.Println("\n=== post hoc: comps also skip sales in the build year ===")
	report(variant, false)
}

// ageZeroShape shows why the post-hoc run exists: by age at sale, the share
// of sales more than 0.5 below their benchmark, which for a built house is
// rare and for a plot is the rule.
func ageZeroShape(all []valued) {
	fmt.Println("\nshare of sales more than 0.5 below the benchmark (the bound), by age at sale:")
	for _, a := range []int{-2, -1, 0, 1, 2, 3} {
		vs := pick(all, func(v valued) bool { return v.age == a })
		low := len(pick(vs, func(v valued) bool { return v.gap <= -hjem.MaxOwnGap }))
		if len(vs) > 0 {
			fmt.Printf("  age %+d: %5d sales, %3.0f%% at the bound\n", a, len(vs), float64(low)/float64(len(vs))*100)
		}
	}
}

func fatal(format string, args ...any) {
	fmt.Fprintf(os.Stderr, format+"\n", args...)
	os.Exit(1)
}

func save(cache map[int][]row, file string) {
	b, err := json.Marshal(cache)
	if err == nil {
		err = os.WriteFile(file, b, 0o644)
	}
	if err != nil {
		fatal("cannot write %s: %v", file, err)
	}
}

// fetchPostcode reads every page of one postcode's sold list. Through
// hjem.DefaultClient, so the pages wait their turn in the pacing Hjem already
// keeps towards Boliga, five requests per eleven seconds.
func fetchPostcode(pc int) ([]row, error) {
	var rows []row
	for page := 1; ; page++ {
		resp, err := hjem.DefaultClient.Get(fmt.Sprintf(soldURL, fromYear, pc, pc, page))
		if err != nil {
			return nil, err
		}
		var body struct {
			Meta struct {
				TotalPages int `json:"totalPages"`
			} `json:"meta"`
			Results []row `json:"results"`
		}
		if resp.StatusCode != http.StatusOK {
			resp.Body.Close()
			return nil, fmt.Errorf("page %d: status %d", page, resp.StatusCode)
		}
		err = json.NewDecoder(resp.Body).Decode(&body)
		resp.Body.Close()
		if err != nil {
			return nil, fmt.Errorf("page %d: %v", page, err)
		}
		rows = append(rows, body.Results...)
		if page >= body.Meta.TotalPages || len(body.Results) == 0 {
			return rows, nil
		}
	}
}

// valued is one house sale held against its benchmark.
type valued struct {
	postcode int
	home     string // postcode and address: the cluster for the home-clustered error
	age      int    // year of sale less build year; negative when built after
	gap      float64
	spread   float64 // the comps' log spread, unclamped
}

// valuePostcode values each of one postcode's house sales against the others.
// It returns the valued sales and how many rows were usable at all.
//
// The addresses are laid out as a lookup's would be, with index 0 the home
// being valued: ComputeCompsBenchmark skips the sales at index 0 as the home's
// own and reads every other sale's size, rooms and build year off its
// address. Rather than build that slice once per sale, slot 0 is re-pointed at
// each subject in turn and the subject's own sale is moved to index 0 for the
// call, which leaves it out.
//
// A sale is used as a comp only if the house was at least minCompAge years
// old when it sold: 0 skips the houses built after their sale, 1 also those
// sold in the year they were built.
func valuePostcode(pc int, rows []row, filter, minCompAge int) ([]valued, int) {
	addrs := []*hjem.Address{nil}
	var sales []*hjem.JSONSale
	for _, r := range rows {
		if r.SaleType != "Alm. Salg" || r.SoldDate.Year() < fromYear || r.Size <= 0 || r.Price <= 0 {
			continue
		}
		addrs = append(addrs, &hjem.Address{
			DawaID:     r.Address,
			PostalCode: strconv.Itoa(pc),
			// Address keeps x in .Latitude and y in .Longtitude (addrLatLon),
			// so Boliga's longitude goes in the field named for latitude.
			Latitude:           r.Longitude,
			Longtitude:         r.Latitude,
			BoligaPropertyKind: hjem.PropertyHouse,
			BoligaBuildingSize: r.Size,
			BoligaRooms:        int(math.Round(r.Rooms)),
			BoligaBuiltYear:    r.BuildYear,
		})
		sales = append(sales, &hjem.JSONSale{
			AddrIndex: len(addrs) - 1,
			Amount:    r.Price,
			SqMeters:  r.Size,
			Rooms:     int(math.Round(r.Rooms)),
			BuildYear: r.BuildYear,
			When:      r.SoldDate,
		})
	}
	if len(sales) == 0 {
		return nil, 0
	}

	// The yearly price levels and the outlier filter, as the lookup computes
	// them. SalesStatistics edits the slice it is given, so it gets a copy.
	kept, agg := hjem.SalesStatistics(addrs, append([]*hjem.JSONSale(nil), sales...), filter)

	// The comps: what survived the outlier filter, less the sales of a house
	// too young at the sale. An unknown build year (0) stays, as in a lookup.
	bySale := map[int]*hjem.JSONSale{}
	var comps []*hjem.JSONSale
	for _, s := range kept {
		if s.BuildYear > 0 && s.When.Year()-s.BuildYear < minCompAge {
			continue
		}
		c := *s
		comps = append(comps, &c)
		bySale[s.AddrIndex] = &c
	}

	// Every sale is a subject, the outliers too: the lookup never filters the
	// searched home's own sale, and the gap is bounded instead.
	var out []valued
	for _, s := range sales {
		subject := addrs[s.AddrIndex]
		if subject.BoligaBuiltYear == 0 {
			continue
		}
		addrs[0] = subject
		own := bySale[s.AddrIndex]
		if own != nil {
			own.AddrIndex = 0
		}
		b := hjem.ComputeCompsBenchmark(subject, addrs, comps, agg, s.When)
		if own != nil {
			own.AddrIndex = s.AddrIndex
		}
		if b == nil || b.SqmPrice <= 0 {
			continue
		}
		out = append(out, valued{
			postcode: pc,
			home:     strconv.Itoa(pc) + "|" + subject.DawaID,
			age:      s.When.Year() - subject.BoligaBuiltYear,
			gap:      clamp(math.Log(float64(s.Amount) / float64(s.SqMeters) / b.SqmPrice)),
			spread:   b.LogSpread,
		})
	}
	return out, len(sales)
}

func clamp(x float64) float64 {
	return math.Max(-hjem.MaxOwnGap, math.Min(hjem.MaxOwnGap, x))
}

func clampSpread(s float64) float64 {
	return math.Max(minSpread, math.Min(maxSpread, s))
}

// stat is a mean gap with its standard error clustered by a key: the sales in
// one cluster share whatever is odd about it, and counting them as
// independent would make the mean look surer than it is.
type stat struct {
	n, clusters int
	mean, se    float64
}

func clustered(vs []valued, key func(valued) string) stat {
	st := stat{n: len(vs)}
	if st.n == 0 {
		return st
	}
	for _, v := range vs {
		st.mean += v.gap
	}
	st.mean /= float64(st.n)
	sums := map[string]float64{}
	for _, v := range vs {
		sums[key(v)] += v.gap - st.mean
	}
	st.clusters = len(sums)
	var meat float64
	for _, s := range sums {
		meat += s * s
	}
	// The small-sample correction G/(G-1), which matters at eighteen
	// postcodes and not at thousands of homes.
	if st.clusters > 1 {
		meat *= float64(st.clusters) / float64(st.clusters-1)
	}
	st.se = math.Sqrt(meat) / float64(st.n)
	return st
}

func byHome(v valued) string     { return v.home }
func byPostcode(v valued) string { return strconv.Itoa(v.postcode) }

// passes is the rule from the doc comment.
func passes(st stat) bool {
	return st.n >= 2 && st.mean >= minGap && st.mean-z95*st.se > 0
}

// defaultAnswer is the answer, of 4 and 5, whose condition step at spread is
// nearest gap.
func defaultAnswer(gap, spread float64) int {
	step := func(a int) float64 { return conditionZ[a] * conditionWeight * clampSpread(spread) }
	if math.Abs(gap-step(5)) < math.Abs(gap-step(4)) {
		return 5
	}
	return 4
}

type bucket struct {
	label  string
	lo, hi int // ages, inclusive
}

var buckets = []bucket{
	{"0–1", 0, 1}, {"2–3", 2, 3}, {"4–5", 4, 5}, {"6–10", 6, 10},
	{"11–15", 11, 15}, {"16–25", 16, 25}, {"26+", 26, math.MaxInt},
}

func pick(vs []valued, keep func(valued) bool) []valued {
	var out []valued
	for _, v := range vs {
		if keep(v) {
			out = append(out, v)
		}
	}
	return out
}

// report prints the buckets of one run. applyRule is false for the post-hoc
// run, whose pass column and schedule are left out so that it cannot be read
// as a verdict.
func report(all []valued, applyRule bool) {
	if len(all) == 0 {
		return
	}

	var spreads []float64
	for _, v := range all {
		if v.age >= 0 {
			spreads = append(spreads, v.spread)
		}
	}
	sort.Float64s(spreads)
	medSpread := spreads[len(spreads)/2]
	fmt.Printf("comps' log spread, median: %.3f (held to %.3f for the condition step); step of 4 \"God\" there: %+.3f, of 5 \"Som ny\": %+.3f\n\n",
		medSpread, clampSpread(medSpread),
		conditionZ[4]*conditionWeight*clampSpread(medSpread), conditionZ[5]*conditionWeight*clampSpread(medSpread))

	fmt.Printf("%-24s %6s %6s %8s %7s %18s %7s %8s %7s %s\n",
		"age at sale (years)", "n", "homes", "mean gap", "s.e.", "95% CI", "z", "pc s.e.", "pass", "")
	z := func(vs []valued) float64 {
		var s float64
		for _, v := range vs {
			s += v.gap / (conditionWeight * clampSpread(v.spread))
		}
		return s / float64(len(vs))
	}
	line := func(label string, vs []valued) stat {
		h := clustered(vs, byHome)
		if h.n == 0 {
			fmt.Printf("%-24s %6d\n", label, 0)
			return h
		}
		p := clustered(vs, byPostcode)
		verdict := "-"
		if applyRule {
			verdict = "no"
			if passes(h) {
				verdict = "yes"
			}
		}
		fmt.Printf("%-24s %6d %6d %+8.3f %7.3f   [%+6.3f, %+6.3f] %+7.2f %8.3f %7s\n",
			label, h.n, h.clusters, h.mean, h.se, h.mean-z95*h.se, h.mean+z95*h.se, z(vs), p.se, verdict)
		return h
	}
	results := map[string]stat{}
	for _, b := range buckets {
		results[b.label] = line(b.label, pick(all, func(v valued) bool { return v.age >= b.lo && v.age <= b.hi }))
	}
	line("0–3, pooled", pick(all, func(v valued) bool { return v.age >= 0 && v.age <= 3 }))
	line("  of those, age 0", pick(all, func(v valued) bool { return v.age == 0 }))
	line("  of those, age 1", pick(all, func(v valued) bool { return v.age == 1 }))
	line("1–3", pick(all, func(v valued) bool { return v.age >= 1 && v.age <= 3 }))
	line("all, built by the sale", pick(all, func(v valued) bool { return v.age >= 0 }))
	fmt.Println()
	line("check: built after sale", pick(all, func(v valued) bool { return v.age < 0 }))
	fmt.Println("  (expected clearly negative: the row's size and build year are the house that replaced the one sold)")

	fmt.Println("\nby postcode, ages 1–3:")
	for _, pc := range postcodes {
		vs := pick(all, func(v valued) bool { return v.postcode == pc && v.age >= 1 && v.age <= 3 })
		if len(vs) == 0 {
			fmt.Printf("  %d %6d\n", pc, 0)
			continue
		}
		h := clustered(vs, byHome)
		fmt.Printf("  %d %6d %+8.3f %7.3f\n", pc, h.n, h.mean, h.se)
	}

	if !applyRule {
		return
	}
	fmt.Println("\nschedule (a default condition where the bucket passes):")
	granted := false
	for _, b := range buckets {
		st := results[b.label]
		if !passes(st) {
			continue
		}
		granted = true
		a := defaultAnswer(st.mean, medSpread)
		fmt.Printf("  ages %-6s default %d %q (measured gap %+.3f)\n", b.label, a, answerName[a], st.mean)
	}
	if !passes(results["0–1"]) && !passes(results["2–3"]) {
		fmt.Println("  no default; the age kernel already prices new houses")
	} else if !granted {
		fmt.Println("  none")
	}
}
