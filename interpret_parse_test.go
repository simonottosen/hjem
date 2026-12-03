package hjem

import (
	"slices"
	"strings"
	"testing"
)

func fl(v float64) *float64 { return &v }

// A small street of flats, a few houses and one holiday home. Index 0 is the
// searched home: an 85 m², 3-room flat on 2. sal from 1902, sold for 4.2m.
func parseTestAddrs() []filterAddr {
	return []filterAddr{
		{idx: 0, kind: "apartment", street: "Saxogade", number: "8", zip: "1662", floor: fl(2), areal: 85, rooms: 3, built: 1902, saleYear: 2019, price: 4_200_000},
		{idx: 1, kind: "apartment", street: "Saxogade", number: "8", zip: "1662", floor: fl(-1), areal: 40, rooms: 1, built: 1902, saleYear: 2012, price: 1_500_000},
		{idx: 2, kind: "apartment", street: "Saxogade", number: "8", zip: "1662", floor: fl(0), areal: 60, rooms: 2, built: 1902, saleYear: 2016, price: 2_500_000},
		{idx: 3, kind: "apartment", street: "Saxogade", number: "8", zip: "1662", floor: fl(4), areal: 95, rooms: 3, built: 1902, saleYear: 2021, price: 5_100_000},
		{idx: 4, kind: "apartment", street: "Saxogade", number: "15", zip: "1662", floor: fl(0), areal: 72, rooms: 3, built: 1935, saleYear: 2008, price: 2_900_000},
		{idx: 5, kind: "apartment", street: "Saxogade", number: "15", zip: "1662", floor: fl(1), areal: 80, rooms: 3, built: 1935, saleYear: 2020, price: 4_000_000},
		{idx: 6, kind: "apartment", street: "Flensborggade", number: "40", zip: "1669", floor: fl(3), areal: 110, rooms: 4, built: 2004, saleYear: 2022, price: 7_800_000},
		{idx: 7, kind: "house", street: "Valbyvej", number: "2", zip: "2500", areal: 160, rooms: 6, built: 1948, saleYear: 2018, price: 9_500_000},
		{idx: 8, kind: "house", street: "Valbyvej", number: "9", zip: "2500", areal: 140, rooms: 5, built: 1972, saleYear: 2010, price: 6_200_000},
		{idx: 9, kind: "sharedhouse", street: "Valbyvej", number: "20", zip: "2500", areal: 105, rooms: 4, built: 1999, saleYear: 2015, price: 4_400_000},
		{idx: 10, kind: "vacation", street: "Strandvejen", number: "1", zip: "3100", areal: 65, rooms: 3, built: 1965, saleYear: 2021, price: 2_100_000},
	}
}

// answers builds the model's yes/no answers from probabilities.
func answers(p map[string]float64) textAnswers {
	a := textAnswers{}
	for k, v := range p {
		a[k] = decisionAnswer{Type: "noul", Noul: fl(v)}
	}
	return a
}

// The model's answers below are the kind it gave during probing; the test is
// of what code makes of them.
func TestInterpretTextRemovesWhatTheSentenceSays(t *testing.T) {
	addrs := parseTestAddrs()
	cases := []struct {
		text    string
		answers map[string]float64
		want    []int
	}{
		{"Fjern alle lejligheder i stuen",
			map[string]float64{"asks_filter": .97, "kind_apartment": .95, "has_etage": .9}, []int{2, 4}},
		{"Fjern kælderen", map[string]float64{"asks_filter": .9, "has_etage": .8}, []int{1}},
		{"Fjern alt under 70 kvm", map[string]float64{"asks_filter": .95, "has_areal": .9}, []int{1, 2, 10}},
		{"Fjern alt mellem 2 og 4 mio", map[string]float64{"asks_filter": .9, "has_pris": .9}, []int{2, 4, 5, 10}},
		// Two bounds on one field that leave a range mean the range, not
		// either bound; two that cannot both hold mean either end.
		{"Fjern boliger over 50 kvm og under 100 kvm", map[string]float64{"asks_filter": .9, "has_areal": .9},
			[]int{2, 3, 4, 5, 10}},
		{"Fjern alt under 50 kvm eller over 150 kvm", map[string]float64{"asks_filter": .9, "has_areal": .9},
			[]int{1, 7}},
		{"Fjern 1. og 4. sal", map[string]float64{"asks_filter": .9, "has_etage": .9}, []int{3, 5}},
		{"Behold kun villaer og rækkehuse",
			map[string]float64{"asks_filter": .9, "kind_house": .9, "kind_sharedhouse": .85}, []int{1, 2, 3, 4, 5, 6, 10}},
		{"Fjern Saxogade 8 og 15",
			map[string]float64{"asks_filter": .9, "street_1": .95}, []int{1, 2, 3, 4, 5}},
		{"Fjern Saxogade 15", map[string]float64{"asks_filter": .9, "street_1": .95}, []int{4, 5}},
		{"Fjern huse bygget før 1950",
			map[string]float64{"asks_filter": .9, "kind_house": .9, "has_opfoert": .9}, []int{7}},
		{"Fjern alt med 4 eller flere værelser",
			map[string]float64{"asks_filter": .9, "has_vaerelser": .9}, []int{6, 7, 8, 9}},
		{"Fjern boliger solgt før 2012", map[string]float64{"asks_filter": .9, "has_salgsaar": .9}, []int{4, 8}},
		{"Fjern lejligheder over 3. sal",
			map[string]float64{"asks_filter": .9, "kind_apartment": .9, "has_etage": .9}, []int{3}},
		{"Fjern alt bygget i 1900-tallet", map[string]float64{"asks_filter": .9, "has_opfoert": .9},
			[]int{1, 2, 3, 4, 5, 7, 8, 9, 10}},
		{"Fjern sommerhuse i 3100",
			map[string]float64{"asks_filter": .9, "kind_vacation": .9, "zip_3100": .9}, []int{10}},
		// Vague words: the top or bottom quarter of what the rest matches.
		{"Fjern de dyreste", map[string]float64{"asks_filter": .9, "has_pris": .7}, []int{6, 7, 8}},
		{"Fjern de mindste lejligheder",
			map[string]float64{"asks_filter": .9, "kind_apartment": .9, "has_areal": .7}, []int{1, 2}},
		// Against the searched home.
		{"Fjern alt større end min bolig",
			map[string]float64{"asks_filter": .9, "has_areal": .8, "vs_mine": .9}, []int{3, 6, 7, 8, 9}},
		{"Fjern lejligheder der er dyrere end min",
			map[string]float64{"asks_filter": .9, "kind_apartment": .9, "has_pris": .8, "vs_mine": .9}, []int{3, 6}},
		// 3, 4 and 5 are flats within 20 % of 85 m² and one room of three.
		{"Vis kun boliger som min", map[string]float64{"asks_filter": .9, "vs_mine": .9},
			[]int{1, 2, 6, 7, 8, 9, 10}},
		{"Fjern tagetagen", map[string]float64{"asks_filter": .9, "has_etage": .6, "top_floor": .9}, []int{3, 5, 6}},
		// Not requests.
		{"Fjern ikke noget", map[string]float64{"asks_filter": .2}, nil},
		{"Hvad betyder kvadratmeterpris?", map[string]float64{"asks_filter": .05, "has_m2pris": .6}, nil},
		{"Hvor mange lejligheder er der?", map[string]float64{"asks_filter": .1, "kind_apartment": .7}, nil},
		{"Fjern alt", map[string]float64{"asks_filter": .95}, []int{1, 2, 3, 4, 5, 6, 7, 8, 9, 10}},
	}
	for _, c := range cases {
		t.Run(c.text, func(t *testing.T) {
			cands := candidatesFor(c.text, addrs)
			// The tests' street keys assume the order Flensborggade, Saxogade.
			cands.streets = []string{"Flensborggade", "Saxogade"}
			flt := interpretText(c.text, answers(c.answers), cands)
			got := matchedBy(addrs, 0, flt)
			if !slices.Equal(got, c.want) && !(len(got) == 0 && len(c.want) == 0) {
				t.Errorf("removed %v, want %v (read as %q)", got, c.want, describeFilter(flt))
			}
		})
	}
}

func TestInterpretTextNeverRemovesTheSearchedHome(t *testing.T) {
	addrs := parseTestAddrs()
	flt := interpretText("Fjern alle lejligheder", answers(map[string]float64{"asks_filter": .9, "kind_apartment": .9}),
		textCandidates{kinds: []string{"apartment", "house", "sharedhouse", "vacation"}})
	if got := matchedBy(addrs, 0, flt); slices.Contains(got, 0) {
		t.Fatalf("removed %v, which includes the searched home", got)
	}
}

func TestCandidatesAskOnlyAboutStreetsTheSentenceNames(t *testing.T) {
	addrs := parseTestAddrs()
	c := candidatesFor("Fjern alt på flensborgade i 1669", addrs)
	if !slices.Equal(c.streets, []string{"Flensborggade"}) {
		t.Errorf("streets = %v, want the misspelt Flensborggade only", c.streets)
	}
	if !slices.Equal(c.zips, []string{"1669"}) {
		t.Errorf("zips = %v, want 1669", c.zips)
	}
	if len(c.kinds) != 4 {
		t.Errorf("kinds = %v, want all four present", c.kinds)
	}
	q := textQuestions(c)
	for _, k := range []string{"asks_filter", "street_0", "zip_1669", "kind_apartment", "has_pris", "top_floor"} {
		if _, ok := q[k]; !ok {
			t.Errorf("no question %q", k)
		}
	}
}

func TestDescribeFilterReadsBackInDanish(t *testing.T) {
	cands := textCandidates{streets: []string{"Saxogade"}, kinds: []string{"apartment", "house"}}
	cases := []struct {
		text    string
		answers map[string]float64
		want    string
	}{
		{"Fjern alle lejligheder i stuen", map[string]float64{"asks_filter": .9, "kind_apartment": .9},
			"fjern lejligheder, stuen"},
		{"Fjern alt mellem 2 og 4,5 mio", map[string]float64{"asks_filter": .9, "has_pris": .9},
			"fjern boliger, pris mellem 2 mio. kr. og 4,5 mio. kr."},
		{"Behold kun salg efter 2015", map[string]float64{"asks_filter": .9, "has_salgsaar": .9},
			"behold kun boliger, solgt efter 2015"},
		{"Fjern Saxogade 8", map[string]float64{"asks_filter": .9, "street_0": .9}, "fjern boliger, på Saxogade 8"},
		{"Fjern boliger over 50 kvm og under 100 kvm", map[string]float64{"asks_filter": .9, "has_areal": .9},
			"fjern boliger, areal over 50 m² og areal under 100 m²"},
		{"Fjern alt under 50 kvm eller over 150 kvm", map[string]float64{"asks_filter": .9, "has_areal": .9},
			"fjern boliger, areal under 50 m² eller areal over 150 m²"},
		{"Fjern de dyreste villaer", map[string]float64{"asks_filter": .9, "kind_house": .9},
			"fjern de dyreste villaer (en fjerdedel)"},
	}
	for _, c := range cases {
		if got := describeFilter(interpretText(c.text, answers(c.answers), cands)); got != c.want {
			t.Errorf("%q read as %q, want %q", c.text, got, c.want)
		}
	}
}

func TestFloorValueReadsDARDesignations(t *testing.T) {
	for in, want := range map[string]float64{"st": 0, "kl": -1, "k2": -1, "1": 1, "12": 12} {
		if got := floorValue(&in); got == nil || *got != want {
			t.Errorf("floorValue(%q) = %v, want %v", in, got, want)
		}
	}
	if s := "mezz"; floorValue(&s) != nil {
		t.Errorf("an unknown designation should have no floor")
	}
}

func TestFoldTextSpellsDanishInASCII(t *testing.T) {
	if got := foldText("Større end 50 m² på Ørstedsvej"); !strings.Contains(got, "stoerre end 50 m2 paa oerstedsvej") {
		t.Errorf("foldText = %q", got)
	}
}

// The model missed the misspelt street in "Fjern alt på Haderslevsgade", and
// with nothing else understood the sentence fell through to "remove
// everything". The street is now read in code, and "fjern alt" with
// anything else in the sentence never removes everything.
func TestInterpretTextStreetsAndEverything(t *testing.T) {
	addrs := parseTestAddrs()
	cands := textCandidates{streets: []string{"Flensborggade", "Saxogade"},
		kinds: []string{"apartment", "house", "sharedhouse", "vacation"}}
	cases := []struct {
		text string
		mode string
		want []int
	}{
		// The model says no to every street here; code finds them.
		{"Fjern alt på Flensborgade", "fjern", []int{6}},
		{"Fjern Saxogaade 15", "fjern", []int{4, 5}},
		{"Fjern alt på Nørrebrogade", "intet", nil},
		{"Fjern alle boliger", "alt", []int{1, 2, 3, 4, 5, 6, 7, 8, 9, 10}},
		{"Vis alt", "intet", nil},
		{"Fjern ikke alt", "intet", nil},
		// Putting back is the same reading, applied the other way.
		{"Medtag Saxogade igen", "medtag", []int{1, 2, 3, 4, 5}},
		{"Tag lejlighederne i stuen med igen", "medtag", []int{2, 4}},
		{"Medtag alle igen", "medtag_alt", []int{1, 2, 3, 4, 5, 6, 7, 8, 9, 10}},
		{"Medtag kun villaer", "behold", []int{1, 2, 3, 4, 5, 6, 9, 10}},
	}
	for _, c := range cases {
		t.Run(c.text, func(t *testing.T) {
			flt := interpretText(c.text, answers(map[string]float64{"asks_filter": .9, "has_etage": .6}), cands)
			got := matchedBy(addrs, 0, flt)
			if flt.mode != c.mode || !slices.Equal(got, c.want) && !(len(got) == 0 && len(c.want) == 0) {
				t.Errorf("mode %s, matched %v; want %s, %v (read as %q)", flt.mode, got, c.mode, c.want, describeFilter(flt))
			}
		})
	}
}

func TestFindStreetsAllowsMisspellingOnlyOnLongNames(t *testing.T) {
	streets := []string{"Haderslevgade", "Stien", "Gammel Kongevej"}
	for text, want := range map[string]string{
		"fjern haderslevsgade":           "Haderslevgade",
		"fjern hadreslevgade 25":         "Haderslevgade",
		"fjern alt paa gl kongevej":      "",
		"fjern gammel kongevej":          "Gammel Kongevej",
		"fjern alle lejligheder i stuen": "",
		"fjern stien":                    "Stien",
	} {
		var got string
		if m := findStreets(text, streets); len(m) > 0 {
			got = m[0].street
		}
		if got != want {
			t.Errorf("%q: found %q, want %q", text, got, want)
		}
	}
}
