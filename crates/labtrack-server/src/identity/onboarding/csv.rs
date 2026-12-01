// Preserve physical line numbers across quoted fields and reject ambiguous quoting.
pub(super) fn records(input: &str) -> Result<Vec<(usize, Vec<String>)>, usize> {
    enum State {
        Start,
        Plain,
        Quoted,
        Closed,
    }
    let mut state = State::Start;
    let mut rows = Vec::new();
    let mut fields = Vec::new();
    let mut field = String::new();
    let mut line = 1;
    let mut start = 1;
    let mut chars = input.trim_start_matches('\u{feff}').chars().peekable();
    while let Some(mut c) = chars.next() {
        if c == '\r' {
            if chars.peek() == Some(&'\n') {
                chars.next();
            }
            c = '\n';
        }
        if c == '\n' {
            line += 1;
        }
        match (&state, c) {
            (State::Start, '"') => state = State::Quoted,
            (State::Quoted, '"') => state = State::Closed,
            (State::Closed, '"') => {
                field.push('"');
                state = State::Quoted;
            }
            (State::Quoted, _) => field.push(c),
            (_, ',') => {
                fields.push(std::mem::take(&mut field));
                state = State::Start;
            }
            (_, '\n') => {
                fields.push(std::mem::take(&mut field));
                rows.push((start, std::mem::take(&mut fields)));
                start = line;
                state = State::Start;
            }
            (State::Closed, _) | (State::Plain, '"') => return Err(line),
            _ => {
                field.push(c);
                state = State::Plain;
            }
        }
    }
    if matches!(state, State::Quoted) {
        return Err(line);
    }
    if !fields.is_empty() || !matches!(state, State::Start) {
        fields.push(field);
        rows.push((start, fields));
    }
    Ok(rows)
}
