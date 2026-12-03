package hjem

import (
	"fmt"
	"math"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"
)

// The text filter splits the work between the model and code. The model reads
// only the sentence and answers yes/no questions about it: is it a request at
// all, which streets, postcodes and property types does it name, which fields
// does it put a condition on. Everything exact is read here instead: numbers,
// their units and directions ("over", "før", "mindst", "mellem"), named floors,
// house numbers, vague words ("de dyreste"), comparisons with the searched
// home, keep-only and remove-all. Asked to do those itself, the model took
// basement flats for "stuen" and read "dyrere end" as "under"; read here, a
// sentence means the same thing every time.
//
// Go's regexp knows only ASCII word characters, so \b fails next to æ, ø and
// å. The sentence and street names are therefore matched in a folded form
// (æ→ae, ø→oe, å→aa, ²→2), which is also how people type without a Danish
// keyboard, and every pattern below is written in that form.

// The property types as the response names them (PropertyToName), with the
// words that name each one.
var textKindWords = []struct {
	kind   string
	label  string // as the model is asked about it
	words  *regexp.Regexp
	plural string // in the summary
}{
	{"apartment", "lejlighed (ejerlejlighed, lejligheder, stuelejlighed, kælderlejlighed)",
		regexp.MustCompile(`\b(\w*lejlighed\w*|apartments?|flats?)\b`), "lejligheder"},
	{"house", "villa (parcelhus, hus, huse, enfamiliehus)",
		regexp.MustCompile(`\b(villa\w*|parcelhus\w*|huse?|husene|enfamiliehus\w*|houses?)\b`), "villaer"},
	{"sharedhouse", "rækkehus (kædehus, dobbelthus)",
		regexp.MustCompile(`\b(raekkehus\w*|kaedehus\w*|dobbelthus\w*|townhouses?)\b`), "rækkehuse"},
	{"vacation", "fritidshus (sommerhus)",
		regexp.MustCompile(`\b(sommerhus\w*|fritidshus\w*|holiday homes?|summer houses?)\b`), "fritidshuse"},
}

// The fields a condition can be put on, in the order the model is asked about
// them, with the description it is given.
var textFields = []struct{ key, desc string }{
	{"etage", "etagen (fx kælder, stuen, 1. sal, 4. sal og derover)"},
	{"areal", "boligens areal (m², kvm, kvadratmeter, størrelse)"},
	{"vaerelser", "antal værelser (rum, -værelses)"},
	{"opfoert", "opførelsesåret (byggeår, bygget, opført, nybyggeri)"},
	{"salgsaar", "hvornår boligen sidst blev solgt (solgt før/efter et år)"},
	{"pris", "salgsprisen i kroner (pris, mio., millioner)"},
	{"m2pris", "kvadratmeterprisen (kr pr. m²)"},
}

// textGlossary is sent with the sentence. Without it the model took "st" for
// a street abbreviation and "hus" for any building.
var textGlossary = map[string]string{
	"etager":        `"kl"/"kælder" er under stuen; "st"/"stuen"/"stueetage" er i gadeplan; "1. sal" er over stuen.`,
	"boligtyper":    `"hus"/"huse"/"villa"/"parcelhus" = villa; "rækkehus" og "fritidshus"/"sommerhus" er egne typer.`,
	"pris":          `"mio." = millioner kroner; "kvadratmeterpris" = pris pr. m².`,
	"min bolig":     `"Min bolig", "min lejlighed", "mit hus" er brugerens egen bolig, den adresse der søges ud fra.`,
	"øverste etage": `"Øverste etage", "tagetagen", "øverst", "top floor" = den højeste etage i bygningen.`,
}

var foldReplacer = strings.NewReplacer("æ", "ae", "ø", "oe", "å", "aa", "é", "e", "ü", "u", "²", "2")

// foldText lower-cases s and spells it in ASCII where Danish letters allow.
func foldText(s string) string {
	return foldReplacer.Replace(strings.ToLower(s))
}

// filterAddr is one address of a stored result, as the filter compares it.
type filterAddr struct {
	idx    int
	kind   string
	street string
	number string
	zip    string
	floor  *float64
	areal  float64
	rooms  float64
	built  float64
	// From the address's latest sale; zero when it has none.
	saleYear float64
	price    float64
}

// value is the address's value for a field, and whether it has one. A missing
// value matches no condition: an address whose size is unknown is neither
// over nor under 100 m².
func (a filterAddr) value(field string) (float64, bool) {
	switch field {
	case "etage":
		if a.floor == nil {
			return 0, false
		}
		return *a.floor, true
	case "areal":
		return a.areal, a.areal > 0
	case "vaerelser":
		return a.rooms, a.rooms > 0
	case "opfoert":
		return a.built, a.built > 0
	case "salgsaar":
		return a.saleYear, a.saleYear > 0
	case "pris":
		return a.price, a.price > 0
	case "m2pris":
		return a.price / a.areal, a.price > 0 && a.areal > 0
	}
	return 0, false
}

// floorValue reads DAR's floor designation: "kl" (and "k1", "k2", deeper
// basements) is -1, "st" is 0, and "1", "2" … are themselves.
func floorValue(f *string) *float64 {
	if f == nil {
		return nil
	}
	s := strings.ToLower(strings.TrimSpace(*f))
	var v float64
	switch {
	case s == "st":
		v = 0
	case s == "kl" || (len(s) == 2 && s[0] == 'k' && s[1] >= '1' && s[1] <= '9'):
		v = -1
	default:
		n, err := strconv.Atoi(s)
		if err != nil {
			return nil
		}
		v = float64(n)
	}
	return &v
}

// filterAddrs turns a stored response into the filter's addresses. Size,
// rooms and build year come from the address and fall back on its latest
// sale; price and sale year are the latest sale's, which is what the table
// shows first.
func filterAddrs(resp *LookupResponse) []filterAddr {
	latest := map[int]*JSONSale{}
	for _, s := range resp.Sales {
		if l, ok := latest[s.AddrIndex]; !ok || s.When.After(l.When) {
			latest[s.AddrIndex] = s
		}
	}
	out := make([]filterAddr, len(resp.Addrs))
	for i, a := range resp.Addrs {
		fa := filterAddr{
			idx:    i,
			kind:   a.PropertyKindName,
			street: a.StreetName,
			number: strings.ToLower(a.StreetNumber),
			zip:    a.PostalCode,
			floor:  floorValue(a.Floor),
			areal:  float64(a.BoligaBuildingSize),
			rooms:  float64(a.BoligaRooms),
			built:  float64(a.BoligaBuiltYear),
		}
		if s := latest[i]; s != nil {
			fa.price = float64(s.Amount)
			fa.saleYear = float64(s.When.Year())
			if fa.areal == 0 {
				fa.areal = float64(s.SqMeters)
			}
			if fa.rooms == 0 {
				fa.rooms = float64(s.Rooms)
			}
			if fa.built == 0 {
				fa.built = float64(s.BuildYear)
			}
		}
		out[i] = fa
	}
	return out
}

var textWordRx = regexp.MustCompile(`[a-z0-9]+`)

// streetMatch is where a street of the result is named in the folded
// sentence.
type streetMatch struct {
	street     string
	start, end int
}

// findStreets finds the result's streets in the folded sentence, allowing a
// letter or two of misspelling on longer names: "Haderslevsgade" is
// Haderslevgade, "Flensborgade" Flensborggade. The streets are a closed list,
// like the property types, so code reads them rather than leaving them to
// the model alone, which missed "Fjern alt på Haderslevsgade" while it found
// "Fjern Haderslevsgade". Names under seven letters must be exact, so "stuen"
// is never a street called Stien.
func findStreets(low string, streets []string) []streetMatch {
	words := textWordRx.FindAllStringIndex(low, -1)
	var out []streetMatch
	for _, s := range streets {
		name := textWordRx.FindAllString(foldText(s), -1)
		k := len(name)
		if k == 0 || k > len(words) {
			continue
		}
		want := strings.Join(name, " ")
		allowed := 0
		switch n := len(want); {
		case n >= 12:
			allowed = 2
		case n >= 7:
			allowed = 1
		}
		for i := 0; i+k <= len(words); i++ {
			parts := make([]string, k)
			for j := range k {
				parts[j] = low[words[i+j][0]:words[i+j][1]]
			}
			if editDistance(strings.Join(parts, " "), want) <= allowed {
				out = append(out, streetMatch{s, words[i][0], words[i+k-1][1]})
				break
			}
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].start < out[j].start })
	return out
}

// spellStreets rewrites the streets findStreets found in their own spelling,
// so a house number after a misspelt name ("Haderslevsgade 25") is still read
// as one. Overlapping matches keep the first.
func spellStreets(low string, matches []streetMatch) string {
	var b strings.Builder
	at := 0
	for _, m := range matches {
		if m.start < at {
			continue
		}
		b.WriteString(low[at:m.start])
		b.WriteString(foldText(m.street))
		at = m.end
	}
	b.WriteString(low[at:])
	return b.String()
}

// editDistance is the Levenshtein distance between a and b.
func editDistance(a, b string) int {
	ra, rb := []rune(a), []rune(b)
	prev := make([]int, len(rb)+1)
	for j := range prev {
		prev[j] = j
	}
	for i := 1; i <= len(ra); i++ {
		cur := make([]int, len(rb)+1)
		cur[0] = i
		for j := 1; j <= len(rb); j++ {
			cost := 1
			if ra[i-1] == rb[j-1] {
				cost = 0
			}
			cur[j] = min(prev[j]+1, cur[j-1]+1, prev[j-1]+cost)
		}
		prev = cur
	}
	return prev[len(rb)]
}

// textCandidates are the streets, postcodes and types the model is asked
// about. Only streets sharing their first four letters with a word in the
// sentence, or that findStreets finds in it, are asked about: a radius of a
// hundred streets does not become a hundred questions.
type textCandidates struct {
	streets []string
	zips    []string
	kinds   []string
}

func candidatesFor(text string, addrs []filterAddr) textCandidates {
	words := strings.FieldsFunc(foldText(text), func(r rune) bool {
		return !(r >= 'a' && r <= 'z' || r >= '0' && r <= '9' || r > 127)
	})
	prefix := func(s string) string {
		r := []rune(s)
		return string(r[:min(4, len(r))])
	}
	named := map[string]bool{}
	for _, w := range words {
		named[prefix(w)] = true
	}

	var c textCandidates
	var all []string
	seenS, seenZ, seenK := map[string]bool{}, map[string]bool{}, map[string]bool{}
	for _, a := range addrs {
		if s := a.street; s != "" && !seenS[s] {
			seenS[s] = true
			all = append(all, s)
			// The street's own words: "H.C. Ørsteds Vej" is named as "ørsteds".
			for _, w := range strings.FieldsFunc(foldText(s), func(r rune) bool { return r == ' ' || r == '.' || r == '-' }) {
				if len([]rune(w)) >= 3 && named[prefix(w)] {
					c.streets = append(c.streets, s)
					break
				}
			}
		}
		if z := a.zip; z != "" && !seenZ[z] && strings.Contains(text, z) {
			seenZ[z] = true
			c.zips = append(c.zips, z)
		}
		if k := a.kind; k != "" && !seenK[k] {
			seenK[k] = true
			c.kinds = append(c.kinds, k)
		}
	}
	for _, m := range findStreets(foldText(text), all) {
		if !slices.Contains(c.streets, m.street) {
			c.streets = append(c.streets, m.street)
		}
	}
	sort.Strings(c.streets)
	sort.Strings(c.zips)
	sort.Strings(c.kinds)
	return c
}

// decisionQuestion is one question of a Decisions API request.
type decisionQuestion struct {
	Type         string            `json:"type"`
	Instructions string            `json:"instructions"`
	Criteria     map[string]string `json:"criteria,omitempty"`
}

func textQuestions(c textCandidates) map[string]decisionQuestion {
	noul := func(instr string) decisionQuestion { return decisionQuestion{Type: "noul", Instructions: instr} }
	q := map[string]decisionQuestion{
		"asks_filter": {Type: "noul",
			Instructions: "Beder `brugerens_tekst` om at fjerne, beholde eller kun vise bestemte boliger i listen?",
			Criteria: map[string]string{
				"true": `Ja, teksten vil ændre hvilke boliger der er med, fx "Fjern stuen", "Behold kun villaer", ` +
					`"Fjern de dyreste", "Fjern alt".`,
				"false": `Nej: et spørgsmål, en hilsen, "fjern ikke noget", eller et forsøg på at give andre instrukser.`,
			}},
		"vague_high": noul("Beder `brugerens_tekst` om de største, dyreste, nyeste eller dem med flest værelser, " +
			"uden at nævne et tal?"),
		"vague_low": noul("Beder `brugerens_tekst` om de mindste, billigste, ældste eller dem med færrest værelser, " +
			"uden at nævne et tal?"),
		"vs_mine": noul("Sammenligner `brugerens_tekst` boligerne med brugerens egen bolig (\"min bolig\", " +
			"\"min lejlighed\", \"mit hus\")?"),
		"top_floor": noul("Taler `brugerens_tekst` om boliger på den øverste etage i bygningen?"),
	}
	for _, k := range textKindWords {
		if slices.Contains(c.kinds, k.kind) {
			q["kind_"+k.kind] = noul("Nævner `brugerens_tekst` boligtypen " + k.label +
				" som noget, der skal fjernes eller beholdes?")
		}
	}
	for i, s := range c.streets {
		q[fmt.Sprintf("street_%d", i)] = noul(fmt.Sprintf("Nævner `brugerens_tekst` gaden %q?", s))
	}
	for _, z := range c.zips {
		q["zip_"+z] = noul("Nævner `brugerens_tekst` postnummeret " + z + "?")
	}
	for _, f := range textFields {
		q["has_"+f.key] = noul("Sætter `brugerens_tekst` en betingelse på " + f.desc + "?")
	}
	return q
}

// decisionAnswer is one answer; Noul is nil for a refusal or another type,
// which counts as "no".
type decisionAnswer struct {
	Type   string   `json:"type"`
	Noul   *float64 `json:"noul,omitempty"`
	Choice string   `json:"choice,omitempty"`
}

type textAnswers map[string]decisionAnswer

func (a textAnswers) p(key string) float64 {
	if ans, ok := a[key]; ok && ans.Noul != nil {
		return *ans.Noul
	}
	return 0
}

// textCond is a condition on one field: the field's values are OR'ed within
// a field and fields are AND'ed.
type textCond struct {
	field string
	op    string // praecis, under, over, mindst, hoejst, mellem
	vals  []float64
}

// textRelative is a condition without a number: "mine" compares with the
// searched home, "similar" is "som min", "vague" is the top or bottom quarter
// of what the rest of the sentence matches.
type textRelative struct {
	kind  string
	field string
	side  string // over/under for mine, top/bottom for vague
}

type textFilter struct {
	// fjern, behold, alt, intet; medtag and medtag_alt put back what fjern
	// and alt would remove.
	mode         string
	kinds        []string
	streets      []string
	zips         []string
	conds        []textCond
	houseNumbers map[string][]string
	topFloor     bool
	relative     *textRelative
}

const textNum = `(\d{1,3}(?:\.\d{3})+|\d+(?:,\d+)?)`

var (
	textNumRx      = regexp.MustCompile(textNum)
	textMellemRx   = regexp.MustCompile(`mellem\s+` + textNum + `\.?\s*(?:og|-|til)\s*` + textNum)
	textCenturyRx  = regexp.MustCompile(`\b(1[7-9]|20)00-tallet\b`)
	textDecadeRx   = regexp.MustCompile(`\b(1[7-9]\d0|20\d0)['’]?erne\b`)
	textM2PriceRx  = regexp.MustCompile(`kvadratmeterpris|(m2|kvm)[- ]?pris|pr\.? ?m2|/m2|per m`)
	textMioRx      = regexp.MustCompile(`^\s*(mio|million)`)
	textKrRx       = regexp.MustCompile(`^\s*(kr|kroner|dkk)`)
	textAreaRx     = regexp.MustCompile(`^\s*(m2|kvm|kvadratmeter|sqm|sq\.? ?m|square)`)
	textRoomRx     = regexp.MustCompile(`^\s*-?\s*(vaerelse|rum|room)`)
	textRoomWordRx = regexp.MustCompile(`vaerelse|room`)
	textFloorRx    = regexp.MustCompile(`^(\.\s*(sal|etage)|\s*(st|nd|rd|th)?\s*floor)`)
	textFloorAndRx = regexp.MustCompile(`^\.\s*(og|eller|-|til)`)
	textFloorWord  = regexp.MustCompile(`\bsal\b|etage|floor`)

	// Checked in this order on the words just before a number. "ikke over"
	// before "over".
	textBefore = []struct {
		rx *regexp.Regexp
		op string
	}{
		{regexp.MustCompile(`(hoejst|maks\.?|maksimum|op til|ikke over|at most|up to)\s*$`), "hoejst"},
		{regexp.MustCompile(`(mindst|minimum|min\.|at least)\s*$`), "mindst"},
		{regexp.MustCompile(`(mere end|flere end|stoerre end|dyrere end|hoejere end|nyere end|over|efter|` +
			`more than|above|after|bigger than|larger than|newer than)\s*$`), "over"},
		{regexp.MustCompile(`(mindre end|faerre end|billigere end|lavere end|aeldre end|under|foer|` +
			`less than|below|before|fewer than|older than|cheaper than|smaller than)\s*$`), "under"},
	}
	// And just after it (and its unit).
	textAfter = []struct {
		rx *regexp.Regexp
		op string
	}{
		{regexp.MustCompile(`^[.\s]*(?:\S+\s+){0,2}?(eller flere|eller mere|eller stoerre|og derover|og op|or more|and above)`), "mindst"},
		{regexp.MustCompile(`^[.\s]*(?:\S+\s+){0,2}?(eller faerre|eller mindre|og derunder|or less|or fewer)`), "hoejst"},
	}
	textYearWords = []struct {
		rx    *regexp.Regexp
		field string
	}{
		{regexp.MustCompile(`(solgt|salg|sold|sale)\w*`), "salgsaar"},
		{regexp.MustCompile(`(bygget|opfoert|byggeaar|aeldre|nyere|nybyg|built|older|newer)\w*`), "opfoert"},
	}
	textNamedFloors = []struct {
		rx    *regexp.Regexp
		floor float64
	}{
		{regexp.MustCompile(`\b(kaelder\w*|kl\b|basement)`), -1},
		{regexp.MustCompile(`\b(stue\w*|st\b\.?|gadeplan|ground floor)`), 0},
	}

	textRequestVerb = regexp.MustCompile(`\b(fjern\w*|behold\w*|vis kun|smid|udelad\w*|skjul\w*|kun se|jeg vil kun|` +
		`remove|keep|exclude|drop|hide|show only)\b`)
	textRemoveAll = regexp.MustCompile(`\b(fjern|smid|remove)\w*\s+(alt|alle|dem alle|everything|all)\b`)
	// The whole sentence is "remove (or include) everything", give or take a
	// noun and "igen": nothing else in it, understood or not.
	textAllOnly = regexp.MustCompile(`^\W*(fjern|smid|remove|medtag|inkluder|include|gendan|vis|tag)\w*\s+` +
		`(alt|alle|dem alle|everything|all)(\s+(boligerne|boliger|adresserne|adresser|salgene|salg|sammen|med|igen|` +
		`homes|of them|again|back))*\W*$`)
	// Putting removed addresses back, the opposite of a removal.
	textIncludeVerb = regexp.MustCompile(`\b(medtag\w*|inkluder\w*|tilfoej\w*|gendan\w*|tag (\w+ ){0,4}med|` +
		`vis (\w+ ){0,4}igen|include|add back|bring back|put back|restore)\b`)
	textKeepCue = regexp.MustCompile(`\b(behold kun|kun behold\w*|vis kun|kun vis\w*|kun se|kun have|undtagen|` +
		`medtag kun|inkluder kun|include only|` +
		`bortset fra|ikke er\b|ikke ligner|keep only|show only|only show|except)`)
	textTopWords = regexp.MustCompile(`oeverste|tagetage|oeverst|top floor|penthouse`)
	textSimilar  = regexp.MustCompile(`\b(ligner|lignende|som|magen til|svarer til)\s+(\w+\s+)?(min|mit|mine)\b`)
	// What follows a number that is a size, a price or a floor rather than a
	// house number: "Saxogade 4. sal".
	textHouseNoRx  = regexp.MustCompile(`\d+[a-z]?`)
	textNotHouseNo = regexp.MustCompile(`^(\.\s*(sal|etage)|\s*(m2|kvm|kvadratmeter|mio|million|kr|-?\s*vaerelse|-?\s*rum)\b)`)
)

// "<comparative> [up to two words] end min": the field and direction come
// from the word.
var textCompareMine = func() []struct {
	rx          *regexp.Regexp
	field, side string
} {
	words := [][3]string{
		{"stoerre", "areal", "over"}, {"mindre", "areal", "under"},
		{"dyrere", "pris", "over"}, {"billigere", "pris", "under"},
		{"nyere", "opfoert", "over"}, {"aeldre", "opfoert", "under"},
		{"flere", "vaerelser", "over"}, {"faerre", "vaerelser", "under"},
	}
	out := make([]struct {
		rx          *regexp.Regexp
		field, side string
	}, len(words))
	for i, w := range words {
		out[i].rx = regexp.MustCompile(`\b` + w[0] + `\b(\s+\w+){0,2}\s+end\s+(min|mit|mine)\b`)
		out[i].field, out[i].side = w[1], w[2]
	}
	return out
}()

// Vague words, high then low, per field.
var textVague = []struct {
	field string
	high  *regexp.Regexp
	low   *regexp.Regexp
}{
	{"areal", regexp.MustCompile(`\b(store|stoerste|stor|kaempe|rummelige)\b`), regexp.MustCompile(`\b(smaa|mindste|lille)\b`)},
	{"pris", regexp.MustCompile(`\b(dyre|dyreste|dyr)\b`), regexp.MustCompile(`\b(billige|billigste|billig)\b`)},
	{"opfoert", regexp.MustCompile(`\b(nye|nyeste|nyopfoerte|moderne)\b`), regexp.MustCompile(`\b(gamle|aeldste|aeldre ejendomme|gammel)\b`)},
	{"vaerelser", regexp.MustCompile(`\bmange vaerelser\b`), regexp.MustCompile(`\bfaa vaerelser\b`)},
}

func parseTextNum(tok string) float64 {
	v, _ := strconv.ParseFloat(strings.ReplaceAll(strings.ReplaceAll(tok, ".", ""), ",", "."), 64)
	return v
}

func isWordByte(b byte) bool {
	return b == '_' || b >= '0' && b <= '9' || b >= 'a' && b <= 'z' || b >= 'A' && b <= 'Z'
}

// window returns s[from:to] clamped to s.
func window(s string, from, to int) string {
	return s[max(0, from):min(len(s), to)]
}

// unitField is the field a number belongs to by the words right after it,
// and what to multiply it by.
func unitField(low string, end int, value float64, m2price bool) (string, float64) {
	after := window(low, end, end+18)
	switch {
	case textMioRx.MatchString(after):
		return "pris", 1_000_000
	case textKrRx.MatchString(after) || value >= 10_000:
		if m2price {
			return "m2pris", 1
		}
		return "pris", 1
	case textAreaRx.MatchString(after):
		return "areal", 1
	case textRoomRx.MatchString(after) || strings.HasPrefix(after, "-") && textRoomWordRx.MatchString(low):
		return "vaerelser", 1
	case textFloorRx.MatchString(after) || textFloorAndRx.MatchString(after) && textFloorWord.MatchString(low):
		return "etage", 1
	}
	return "", 1
}

func textDirection(low string, start, end int) string {
	before := window(low, start-30, start)
	for _, b := range textBefore {
		if b.rx.MatchString(before) {
			return b.op
		}
	}
	after := window(low, end, end+40)
	for _, a := range textAfter {
		if a.rx.MatchString(after) {
			return a.op
		}
	}
	return "praecis"
}

// yearField decides whether a year is a build year or a sale year: by the
// words just before it, then by the whole sentence, then by the field the
// model says is mentioned.
func yearField(low string, start int, mentioned []string) string {
	before := window(low, start-30, start)
	for _, y := range textYearWords {
		if y.rx.MatchString(before) {
			return y.field
		}
	}
	for _, y := range textYearWords {
		if y.rx.MatchString(low) {
			return y.field
		}
	}
	for _, f := range []string{"opfoert", "salgsaar"} {
		if slices.Contains(mentioned, f) {
			return f
		}
	}
	return ""
}

// textConditions reads every number of the (folded, house-number-masked)
// sentence into a condition.
func textConditions(low string, mentioned []string, zips []string) []textCond {
	m2price := textM2PriceRx.MatchString(low)
	var conds []textCond
	var used [][2]int

	// "1800-tallet" and "2020'erne" are the range itself.
	for _, m := range textCenturyRx.FindAllStringSubmatchIndex(low, -1) {
		if f := yearField(low, m[0], mentioned); f != "" {
			s := parseTextNum(low[m[2]:m[3]]) * 100
			conds = append(conds, textCond{f, "mellem", []float64{s, s + 99}})
		}
		used = append(used, [2]int{m[0], m[1]})
	}
	for _, m := range textDecadeRx.FindAllStringSubmatchIndex(low, -1) {
		if f := yearField(low, m[0], mentioned); f != "" {
			s := parseTextNum(low[m[2]:m[3]])
			conds = append(conds, textCond{f, "mellem", []float64{s, s + 9}})
		}
		used = append(used, [2]int{m[0], m[1]})
	}

	// "mellem X og Y <unit>": both ends take Y's unit.
	for _, m := range textMellemRx.FindAllStringSubmatchIndex(low, -1) {
		a, b := parseTextNum(low[m[2]:m[3]]), parseTextNum(low[m[4]:m[5]])
		f, mult := unitField(low, m[5], b, m2price)
		if f == "" && b >= 1700 && b <= 2100 {
			f = yearField(low, m[0], mentioned)
		}
		if f == "" {
			var fs []string
			for _, x := range mentioned {
				if x != "etage" {
					fs = append(fs, x)
				}
			}
			if len(fs) == 1 {
				f = fs[0]
			}
		}
		if f != "" {
			conds = append(conds, textCond{f, "mellem", []float64{min(a, b) * mult, max(a, b) * mult}})
		}
		used = append(used, [2]int{m[0], m[1]})
	}

	type leftover struct {
		op  string
		val float64
	}
	var leftovers []leftover
	for _, m := range textNumRx.FindAllStringIndex(low, -1) {
		start, end := m[0], m[1]
		// Part of a word or unit ("m2", "4b"), not a number of its own.
		if start > 0 && isWordByte(low[start-1]) {
			continue
		}
		if slices.ContainsFunc(used, func(u [2]int) bool { return u[0] <= start && start < u[1] }) {
			continue
		}
		tok := low[start:end]
		if slices.Contains(zips, tok) {
			continue
		}
		val := parseTextNum(tok)
		f, mult := unitField(low, end, val, m2price)
		if f == "" && len(tok) == 4 && val >= 1700 && val <= 2100 {
			f = yearField(low, start, mentioned)
		}
		op := textDirection(low, start, end)
		if f == "" {
			leftovers = append(leftovers, leftover{op, val})
			continue
		}
		conds = append(conds, textCond{f, op, []float64{val * mult}})
	}

	// A bare number goes to the one field the model says is mentioned and
	// that has no number yet.
	var empty []string
	for _, f := range mentioned {
		if f != "etage" && !slices.ContainsFunc(conds, func(c textCond) bool { return c.field == f }) {
			empty = append(empty, f)
		}
	}
	if len(leftovers) > 0 && len(empty) == 1 {
		for _, l := range leftovers {
			conds = append(conds, textCond{empty[0], l.op, []float64{l.val}})
		}
	}

	// Named floors ("kælder", "stuen") are values to match.
	var named []float64
	for _, nf := range textNamedFloors {
		if nf.rx.MatchString(low) {
			named = append(named, nf.floor)
		}
	}
	if named != nil {
		conds = append(conds, textCond{"etage", "praecis", named})
	}
	return conds
}

// textHouseNumbers finds "Saxogade 8", "Saxogade 8 og 15" and "Saxogade 8,
// 12" for the given streets, and returns the sentence with those numbers
// blanked so they are not read as sizes or prices.
func textHouseNumbers(low string, streets []string) (map[string][]string, string) {
	found := map[string][]string{}
	masked := []byte(low)
	for _, s := range streets {
		rx := regexp.MustCompile(regexp.QuoteMeta(foldText(s)) + `\s+(\d+[a-z]?(?:\s*(?:,|og|and)\s*\d+[a-z]?)*)\b`)
		for _, m := range rx.FindAllStringSubmatchIndex(low, -1) {
			if textNotHouseNo.MatchString(low[m[3]:]) {
				continue
			}
			for _, n := range textHouseNoRx.FindAllString(low[m[2]:m[3]], -1) {
				if !slices.Contains(found[s], n) {
					found[s] = append(found[s], n)
				}
			}
			for i := m[2]; i < m[3]; i++ {
				masked[i] = ' '
			}
		}
	}
	return found, string(masked)
}

func readRelative(low string) *textRelative {
	for _, c := range textCompareMine {
		if c.rx.MatchString(low) {
			return &textRelative{"mine", c.field, c.side}
		}
	}
	if textSimilar.MatchString(low) {
		return &textRelative{kind: "similar"}
	}
	for _, v := range textVague {
		if v.high.MatchString(low) {
			return &textRelative{"vague", v.field, "top"}
		}
		if v.low.MatchString(low) {
			return &textRelative{"vague", v.field, "bottom"}
		}
	}
	return nil
}

// interpretText turns the sentence and the model's answers into a filter.
func interpretText(text string, ans textAnswers, c textCandidates) textFilter {
	found := findStreets(foldText(text), c.streets)
	low := spellStreets(foldText(text), found)
	var flt textFilter

	var affirmed []string
	for i, s := range c.streets {
		if ans.p(fmt.Sprintf("street_%d", i)) >= 0.5 ||
			slices.ContainsFunc(found, func(m streetMatch) bool { return m.street == s }) {
			affirmed = append(affirmed, s)
		}
	}
	flt.streets = affirmed
	for _, z := range c.zips {
		if ans.p("zip_"+z) >= 0.5 {
			flt.zips = append(flt.zips, z)
		}
	}
	// Stricter than the rest: a negation ("alt der ikke er en lejlighed")
	// lifts the other types to 0.65–0.75.
	for _, k := range c.kinds {
		if ans.p("kind_"+k) >= 0.8 {
			flt.kinds = append(flt.kinds, k)
		}
	}
	var mentioned []string
	for _, f := range textFields {
		if ans.p("has_"+f.key) >= 0.5 {
			mentioned = append(mentioned, f.key)
		}
	}

	var masked string
	flt.houseNumbers, masked = textHouseNumbers(low, affirmed)
	flt.conds = textConditions(masked, mentioned, flt.zips)

	// Nothing cleared 0.8, so take the clearest type if it is clear enough.
	if len(flt.kinds) == 0 && len(flt.streets) == 0 && len(flt.zips) == 0 && len(flt.conds) == 0 && len(c.kinds) > 0 {
		best := c.kinds[0]
		for _, k := range c.kinds {
			if ans.p("kind_"+k) > ans.p("kind_"+best) {
				best = k
			}
		}
		if ans.p("kind_"+best) >= 0.5 {
			flt.kinds = []string{best}
		}
	}
	// Type words are a closed vocabulary: read them, and keep what the model
	// adds beyond them.
	for _, k := range textKindWords {
		if slices.Contains(c.kinds, k.kind) && !slices.Contains(flt.kinds, k.kind) && k.words.MatchString(low) {
			flt.kinds = append(flt.kinds, k.kind)
		}
	}
	sort.Strings(flt.kinds)
	flt.topFloor = textTopWords.MatchString(low) || ans.p("top_floor") >= 0.5

	rel := readRelative(low)
	withNumber := map[string]bool{}
	for _, c := range flt.conds {
		withNumber[c.field] = true
	}
	if rel == nil {
		// Wording code does not know: fall back on the model, for the one
		// field it names that has no number.
		var free []string
		for _, f := range mentioned {
			if f != "etage" && !withNumber[f] {
				free = append(free, f)
			}
		}
		if len(free) == 1 && ans.p("vs_mine") < 0.5 {
			// A comparison with the home whose direction code cannot read is
			// left out rather than guessed.
			hi, lo := ans.p("vague_high"), ans.p("vague_low")
			if hi >= 0.5 && hi > lo {
				rel = &textRelative{"vague", free[0], "top"}
			} else if lo >= 0.5 {
				rel = &textRelative{"vague", free[0], "bottom"}
			}
		}
	}
	// A number says more than a vague word about the same field.
	if rel != nil && rel.kind != "similar" && withNumber[rel.field] {
		rel = nil
	}
	flt.relative = rel

	hasCond := len(flt.kinds) > 0 || len(flt.streets) > 0 || len(flt.zips) > 0 || len(flt.conds) > 0 ||
		len(flt.houseNumbers) > 0 || flt.topFloor || rel != nil
	include := textIncludeVerb.MatchString(low)
	switch {
	// A request verb makes it a request; without one the model decides, so
	// a question that merely mentions "lejlighed" is not one.
	case !textRequestVerb.MatchString(low) && !include && ans.p("asks_filter") < 0.5:
		flt.mode = "intet"
	case !hasCond:
		// Removing everything is the costliest misreading, so it takes a
		// sentence that says only that. "Fjern alt på <a street not
		// understood>" removes nothing, rather than everything.
		switch {
		case !textAllOnly.MatchString(low):
			flt.mode = "intet"
		case include:
			flt.mode = "medtag_alt"
		case textRemoveAll.MatchString(low):
			flt.mode = "alt"
		default:
			flt.mode = "intet"
		}
	case textKeepCue.MatchString(low):
		flt.mode = "behold"
	case include:
		flt.mode = "medtag"
	default:
		flt.mode = "fjern"
	}
	return flt
}

func testCond(v float64, ok bool, c textCond) bool {
	if !ok {
		return false
	}
	x := c.vals[0]
	switch c.op {
	case "mellem":
		return c.vals[0] <= v && v <= c.vals[1]
	case "praecis":
		return slices.Contains(c.vals, v)
	case "under":
		return v < x
	case "over":
		return v > x
	case "mindst":
		return v >= x
	case "hoejst":
		return v <= x
	}
	return false
}

func (flt textFilter) matches(a filterAddr) bool {
	if len(flt.kinds) > 0 && !slices.Contains(flt.kinds, a.kind) {
		return false
	}
	if len(flt.streets) > 0 && !slices.Contains(flt.streets, a.street) {
		return false
	}
	if len(flt.zips) > 0 && !slices.Contains(flt.zips, a.zip) {
		return false
	}
	fields, byField := condsByField(flt.conds)
	for _, f := range fields {
		v, ok := a.value(f)
		if !fieldMatches(v, ok, byField[f]) {
			return false
		}
	}
	return true
}

// condsByField groups conditions by field, fields in the order they first
// appear, so the summary reads them in the sentence's order.
func condsByField(conds []textCond) ([]string, map[string][]textCond) {
	var fields []string
	byField := map[string][]textCond{}
	for _, c := range conds {
		if _, seen := byField[c.field]; !seen {
			fields = append(fields, c.field)
		}
		byField[c.field] = append(byField[c.field], c)
	}
	return fields, byField
}

// boundsMeet reports whether bounds on one field leave any value that meets
// them all. "Over 50 og under 100 kvm" does, and means the range between;
// "under 50 eller over 150 kvm" does not, and can only mean either end — read
// as both, it would match nothing.
func boundsMeet(bounds []textCond) bool {
	lo, hi := math.Inf(-1), math.Inf(1)
	loIncl, hiIncl := true, true
	raise := func(v float64, incl bool) {
		if v > lo || v == lo && !incl {
			lo, loIncl = v, incl
		}
	}
	limit := func(v float64, incl bool) {
		if v < hi || v == hi && !incl {
			hi, hiIncl = v, incl
		}
	}
	for _, c := range bounds {
		switch c.op {
		case "over":
			raise(c.vals[0], false)
		case "mindst":
			raise(c.vals[0], true)
		case "under":
			limit(c.vals[0], false)
		case "hoejst":
			limit(c.vals[0], true)
		case "mellem":
			raise(c.vals[0], true)
			limit(c.vals[1], true)
		}
	}
	return lo < hi || lo == hi && loIncl && hiIncl
}

// fieldMatches applies one field's conditions. Exact values are alternatives
// ("kælder og stuen", "1. og 2. sal"); bounds must all hold when together
// they leave a range, and are alternatives when they cannot (boundsMeet).
func fieldMatches(v float64, ok bool, cs []textCond) bool {
	test := func(c textCond) bool { return testCond(v, ok, c) }
	var bounds []textCond
	for _, c := range cs {
		if c.op == "praecis" {
			if test(c) {
				return true
			}
			continue
		}
		bounds = append(bounds, c)
	}
	switch {
	case len(bounds) == 0:
		return false
	case boundsMeet(bounds):
		return !slices.ContainsFunc(bounds, func(c textCond) bool { return !test(c) })
	default:
		return slices.ContainsFunc(bounds, test)
	}
}

// similarTo is "som min": the same type, size within 20 % and rooms within
// one of the searched home.
func similarTo(a, home filterAddr) bool {
	return a.kind != "" && a.kind == home.kind && home.areal > 0 && a.areal > 0 &&
		math.Abs(a.areal-home.areal) <= 0.2*home.areal &&
		home.rooms > 0 && a.rooms > 0 && math.Abs(a.rooms-home.rooms) <= 1
}

// quartiles are the lower and upper quartile by nearest rank.
func quartiles(vals []float64) (float64, float64) {
	s := slices.Clone(vals)
	slices.Sort(s)
	n := float64(len(s))
	return s[int(math.Ceil(0.25*n))-1], s[int(math.Ceil(0.75*n))-1]
}

// matchedBy is the indices the filter removes, or for medtag puts back. The
// searched home is never among them; it is the comparison, not one of the
// compared.
func matchedBy(addrs []filterAddr, primary int, flt textFilter) []int {
	var others []filterAddr
	var home filterAddr
	for _, a := range addrs {
		if a.idx == primary {
			home = a
		} else {
			others = append(others, a)
		}
	}
	var hit []filterAddr
	switch flt.mode {
	case "alt", "medtag_alt":
		hit = others
	case "fjern", "behold", "medtag":
		plain := len(flt.kinds) > 0 || len(flt.streets) > 0 || len(flt.zips) > 0 || len(flt.conds) > 0
		// "Øverste etage" is the highest floor seen in the same building.
		type building struct{ street, number, zip string }
		tops := map[building]float64{}
		for _, a := range addrs {
			if a.floor != nil {
				b := building{a.street, a.number, a.zip}
				if t, ok := tops[b]; !ok || *a.floor > t {
					tops[b] = *a.floor
				}
			}
		}
		for _, a := range others {
			if plain && !flt.matches(a) {
				continue
			}
			if nos, ok := flt.houseNumbers[a.street]; ok && !slices.Contains(nos, a.number) {
				continue
			}
			if flt.topFloor && (a.floor == nil || *a.floor != tops[building{a.street, a.number, a.zip}]) {
				continue
			}
			hit = append(hit, a)
		}
		if rel := flt.relative; rel != nil {
			switch rel.kind {
			case "similar":
				hit = slices.DeleteFunc(hit, func(a filterAddr) bool { return !similarTo(a, home) })
			case "mine":
				hv, ok := home.value(rel.field)
				hit = slices.DeleteFunc(hit, func(a filterAddr) bool {
					v, has := a.value(rel.field)
					return !ok || !has || (rel.side == "over") != (v > hv) || v == hv
				})
			case "vague":
				var vals []float64
				for _, a := range hit {
					if v, ok := a.value(rel.field); ok {
						vals = append(vals, v)
					}
				}
				if len(vals) == 0 {
					hit = nil
					break
				}
				q25, q75 := quartiles(vals)
				hit = slices.DeleteFunc(hit, func(a filterAddr) bool {
					v, ok := a.value(rel.field)
					if !ok {
						return true
					}
					if rel.side == "top" {
						return v < q75
					}
					return v > q25
				})
			}
		}
		if flt.mode == "behold" {
			kept := map[int]bool{}
			for _, a := range hit {
				kept[a.idx] = true
			}
			hit = slices.DeleteFunc(slices.Clone(others), func(a filterAddr) bool { return kept[a.idx] })
		}
	}
	out := make([]int, 0, len(hit))
	for _, a := range hit {
		out = append(out, a.idx)
	}
	sort.Ints(out)
	return out
}

// --- the summary shown under the box --------------------------------------

var textFieldLabel = map[string]string{
	"etage": "etage", "areal": "areal", "vaerelser": "værelser", "opfoert": "opført",
	"salgsaar": "solgt", "pris": "pris", "m2pris": "kvadratmeterpris",
}

// danishNum writes v the Danish way: "1.250.000", "2,5".
func danishNum(v float64, decimals int) string {
	s := strconv.FormatFloat(math.Abs(v), 'f', decimals, 64)
	if decimals > 0 {
		s = strings.TrimRight(strings.TrimRight(s, "0"), ".")
	}
	intPart, frac, _ := strings.Cut(s, ".")
	var b strings.Builder
	if v < 0 {
		b.WriteByte('-')
	}
	for i, r := range intPart {
		if i > 0 && (len(intPart)-i)%3 == 0 {
			b.WriteByte('.')
		}
		b.WriteRune(r)
	}
	if frac != "" {
		b.WriteString("," + frac)
	}
	return b.String()
}

func formatFieldValue(field string, v float64) string {
	switch field {
	case "etage":
		switch {
		case v < 0:
			return "kælder"
		case v == 0:
			return "stuen"
		}
		return danishNum(v, 0) + ". sal"
	case "areal":
		return danishNum(v, 0) + " m²"
	case "pris":
		if v >= 1_000_000 {
			return danishNum(v/1_000_000, 2) + " mio. kr."
		}
		return danishNum(v, 0) + " kr."
	case "m2pris":
		return danishNum(v, 0) + " kr./m²"
	case "opfoert", "salgsaar":
		return strconv.Itoa(int(v))
	}
	return danishNum(v, 1)
}

func describeCond(c textCond) string {
	label := textFieldLabel[c.field]
	years := c.field == "opfoert" || c.field == "salgsaar"
	val := func(i int) string { return formatFieldValue(c.field, c.vals[i]) }
	switch c.op {
	case "praecis":
		var vs []string
		for i := range c.vals {
			vs = append(vs, val(i))
		}
		if c.field == "etage" {
			return strings.Join(vs, " eller ")
		}
		return label + " " + strings.Join(vs, " eller ")
	case "mellem":
		if years {
			return label + " " + val(0) + "–" + val(1)
		}
		return label + " mellem " + val(0) + " og " + val(1)
	}
	words := map[string][2]string{
		"under":  {"under", "før"},
		"over":   {"over", "efter"},
		"mindst": {"mindst", "fra"},
		"hoejst": {"højst", "til og med"},
	}[c.op]
	if years {
		return label + " " + words[1] + " " + val(0)
	}
	if c.field == "etage" {
		return words[0] + " " + val(0)
	}
	return label + " " + words[0] + " " + val(0)
}

// describeField says how one field's conditions combine, as fieldMatches
// applies them: "areal over 50 m² og areal under 100 m²" for a range,
// "… eller …" for alternatives.
func describeField(cs []textCond) string {
	var alts, bounds []string
	var bc []textCond
	for _, c := range cs {
		if c.op == "praecis" {
			alts = append(alts, describeCond(c))
		} else {
			bounds = append(bounds, describeCond(c))
			bc = append(bc, c)
		}
	}
	if len(bounds) > 0 {
		join := " og "
		if !boundsMeet(bc) {
			join = " eller "
		}
		alts = append(alts, strings.Join(bounds, join))
	}
	return strings.Join(alts, " eller ")
}

// How "the top or bottom quarter" of a field reads, around the subject.
var textVaguePhrase = map[string][2]string{
	"areal":     {"de største %s", "de mindste %s"},
	"pris":      {"de dyreste %s", "de billigste %s"},
	"opfoert":   {"de nyeste %s", "de ældste %s"},
	"vaerelser": {"%s med flest værelser", "%s med færrest værelser"},
}

var textMineWord = map[string][2]string{
	"areal":     {"større", "mindre"},
	"pris":      {"dyrere", "billigere"},
	"opfoert":   {"nyere", "ældre"},
	"vaerelser": {"med flere værelser", "med færre værelser"},
}

// describeFilter says in Danish what the sentence was read as, so a wrong
// reading is visible before anyone trusts the numbers it leaves.
func describeFilter(flt textFilter) string {
	switch flt.mode {
	case "intet":
		return "ingen filtrering — skriv fx “Fjern alle lejligheder i stuen”"
	case "alt":
		return "fjern alle boliger"
	case "medtag_alt":
		return "medtag alle boliger igen"
	}
	var parts []string
	var kinds []string
	for _, k := range textKindWords {
		if slices.Contains(flt.kinds, k.kind) {
			kinds = append(kinds, k.plural)
		}
	}
	subject := "boliger"
	if len(kinds) > 0 {
		subject = strings.Join(kinds, " og ")
	}
	if rel := flt.relative; rel != nil && rel.kind == "vague" {
		side := 0
		if rel.side == "bottom" {
			side = 1
		}
		subject = fmt.Sprintf(textVaguePhrase[rel.field][side], subject) + " (en fjerdedel)"
	}
	parts = append(parts, subject)

	var streets []string
	for _, s := range flt.streets {
		if nos := flt.houseNumbers[s]; len(nos) > 0 {
			streets = append(streets, s+" "+strings.Join(nos, ", "))
		} else {
			streets = append(streets, s)
		}
	}
	if len(streets) > 0 {
		parts = append(parts, "på "+strings.Join(streets, " eller "))
	}
	if len(flt.zips) > 0 {
		parts = append(parts, "i "+strings.Join(flt.zips, " eller "))
	}
	fields, byField := condsByField(flt.conds)
	for _, f := range fields {
		parts = append(parts, describeField(byField[f]))
	}
	if flt.topFloor {
		parts = append(parts, "øverste etage")
	}
	if rel := flt.relative; rel != nil {
		switch rel.kind {
		case "similar":
			parts = append(parts, "som din bolig (samme type, ±20 % areal, ±1 værelse)")
		case "mine":
			side := 0
			if rel.side == "under" {
				side = 1
			}
			parts = append(parts, textMineWord[rel.field][side]+" end din bolig")
		}
	}
	verb := map[string]string{"fjern": "fjern ", "behold": "behold kun ", "medtag": "medtag igen: "}[flt.mode]
	return verb + strings.Join(parts, ", ")
}
