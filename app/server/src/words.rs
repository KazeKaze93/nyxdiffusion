//! The words of a search, understood the same in every list the program searches itself: styles,
//! models, the library, fonts, HDRIs. All of them in any order; no difference between large and
//! small letters, `ё` and `е`, `_` and a space; a comma parts them; the backslashes a prompt puts
//! before its brackets are not seen. Words typed in the other keyboard layout are found too, when
//! as they stand nothing answers to them.

/// A text as the words are looked for in it.
pub fn plain(text: &str) -> String {
    text.chars().flat_map(char::to_lowercase).filter(|one| *one != '\\').map(|one| if one == 'ё' { 'е' } else if one == '_' { ' ' } else { one }).collect()
}

const LATIN: &str = "`qwertyuiop[]asdfghjkl;'zxcvbnm,.~{}:\"<>";
const RUSSIAN: &str = "ёйцукенгшщзхъфывапролджэячсмитьбюёхъжэбю";

/// What the same keys type in the other layout, Latin and Russian.
fn other_layout(text: &str) -> String {
    let key = |from: &str, to: &str, letter: char| from.chars().position(|one| one == letter).and_then(|at| to.chars().nth(at));
    text.chars().flat_map(char::to_lowercase).map(|letter| key(LATIN, RUSSIAN, letter).or_else(|| key(RUSSIAN, LATIN, letter)).unwrap_or(letter)).collect()
}

#[derive(Debug, Default, PartialEq)]
pub struct Words(Vec<String>);

impl Words {
    pub fn of(query: &str) -> Words {
        let words = query.split(|one: char| crate::py::is_space(one) || one == ',').map(|word| plain(word).trim().to_string());
        Words(words.filter(|word| !word.is_empty()).collect())
    }

    /// The words of a query, or those of the other layout when `any` says that nothing answers to
    /// them as they stand and something does to the others.
    pub fn met(query: &str, any: impl Fn(&Words) -> bool) -> Words {
        let words = Words::of(query);
        if words.is_empty() || any(&words) {
            return words;
        }
        let other = Words::of(&other_layout(query));
        if !other.is_empty() && any(&other) { other } else { words }
    }

    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }

    pub fn first(&self) -> Option<&str> {
        self.0.first().map(String::as_str)
    }

    /// Whether a text made plain holds them all.
    pub fn all_in(&self, plain: &str) -> bool {
        self.0.iter().all(|word| plain.contains(word.as_str()))
    }

    /// What a trigram index is asked for: the parts of three letters or more, each as it may be
    /// written in the text itself. "" when there is none to ask for: every text is looked through.
    pub fn trigrams(&self) -> String {
        const MOST: usize = 3;
        let mut parts = Vec::new();
        for part in self.0.iter().flat_map(|word| word.split(|one: char| !one.is_alphanumeric())) {
            // More of them than that: a part between them is enough, what is found is checked again.
            let many = part.matches('е').count() > MOST;
            let part = if many { part.split('е').max_by_key(|one| one.chars().count()).unwrap_or("") } else { part };
            if part.chars().count() < 3 {
                continue;
            }
            let mut written = vec![String::new()];
            for letter in part.chars() {
                if letter == 'е' {
                    written = written.iter().flat_map(|one| [format!("{one}е"), format!("{one}ё")]).collect();
                } else {
                    written.iter_mut().for_each(|one| one.push(letter));
                }
            }
            parts.push(format!("({})", written.iter().map(|one| format!("\"{one}\"")).collect::<Vec<_>>().join(" OR ")));
        }
        parts.join(" AND ")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn words_are_found_however_they_are_written() {
        let holds = |query: &str, text: &str| Words::of(query).all_in(&plain(text));
        assert!(holds("miku  HATSUNE", "Hatsune_Miku"));
        assert!(holds("hatsune_miku (vocaloid)", r"hatsune miku \(vocaloid\), 1girl"));
        assert!(holds("solo, 1girl,", "1girl, solo"));
        assert!(holds("темная елка", "Тёмная ёлка") && holds("ТЁМНАЯ", "темная"));
        assert!(!holds("fox snow", "a fox"));
        assert!(holds("card_00", "Card 001") && !holds("card_00", "card 1, 00"), "joined words stay together");
        assert!(Words::of(" , \\ _ ").is_empty() && Words::of("").is_empty());
    }

    #[test]
    fn the_other_layout_is_tried_only_when_nothing_is_found() {
        let list = ["night sky", "ночь", "лис"];
        let met = |query: &str| {
            let words = Words::met(query, |words| list.iter().any(|one| words.all_in(&plain(one))));
            list.iter().copied().filter(|one| words.all_in(&plain(one))).collect::<Vec<_>>()
        };
        assert_eq!(met("ылн тшпре"), ["night sky"]);
        assert_eq!(met("KBC"), ["лис"]);
        assert_eq!(met("ночь"), ["ночь"]);
        assert!(met("zzz").is_empty());
        assert_eq!(met(" ").len(), 3);
    }

    #[test]
    fn the_index_is_asked_for_what_the_text_may_hold() {
        assert_eq!(Words::of("a fox (snow)").trigrams(), r#"("fox") AND ("snow")"#);
        assert_eq!(Words::of("лес").trigrams(), r#"("лес" OR "лёс")"#);
        assert_eq!(Words::of("ab \"").trigrams(), "");
        assert_eq!(Words::of("перенесение").trigrams(), "");
    }
}
