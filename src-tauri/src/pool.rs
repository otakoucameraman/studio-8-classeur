//! Petites files de travail. La file des vignettes est « dernier arrivé, premier servi » :
//! quand on fait défiler vite, les vignettes visibles à l'écran passent en premier.

use std::sync::{Condvar, Mutex, OnceLock};
use std::thread;

type Job = Box<dyn FnOnce() + Send>;

pub struct Pool {
    stack: Mutex<Vec<Job>>,
    cv: Condvar,
    lifo: bool,
}

impl Pool {
    fn start(threads: usize, lifo: bool) -> &'static Pool {
        let p: &'static Pool = Box::leak(Box::new(Pool {
            stack: Mutex::new(Vec::new()),
            cv: Condvar::new(),
            lifo,
        }));
        for _ in 0..threads {
            thread::spawn(move || loop {
                let job = {
                    let mut s = p.stack.lock().unwrap();
                    loop {
                        if !s.is_empty() {
                            break if p.lifo { s.pop().unwrap() } else { s.remove(0) };
                        }
                        s = p.cv.wait(s).unwrap();
                    }
                };
                let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(job));
            });
        }
        p
    }

    pub fn spawn(&self, job: impl FnOnce() + Send + 'static) {
        self.stack.lock().unwrap().push(Box::new(job));
        self.cv.notify_one();
    }
}

fn cores() -> usize {
    thread::available_parallelism().map(|n| n.get()).unwrap_or(4)
}

/// Vignettes de la grille.
pub fn thumbs() -> &'static Pool {
    static P: OnceLock<&'static Pool> = OnceLock::new();
    P.get_or_init(|| Pool::start(cores().clamp(2, 6), true))
}

/// Grands aperçus de la visionneuse (séparés pour ne jamais attendre la grille).
pub fn previews() -> &'static Pool {
    static P: OnceLock<&'static Pool> = OnceLock::new();
    P.get_or_init(|| Pool::start(2, true))
}

/// Lecture vidéo (requêtes par plages).
pub fn media() -> &'static Pool {
    static P: OnceLock<&'static Pool> = OnceLock::new();
    P.get_or_init(|| Pool::start(4, false))
}

/// Travail de fond (aperçus préparés à l'avance) : peu de fils, pour que
/// l'ordinateur reste fluide pendant qu'on travaille.
pub fn background() -> &'static Pool {
    static P: OnceLock<&'static Pool> = OnceLock::new();
    P.get_or_init(|| Pool::start((cores() / 4).clamp(1, 2), false))
}
