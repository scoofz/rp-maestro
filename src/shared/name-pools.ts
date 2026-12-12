import type { ChatLang } from './lang.ts';
import type { CulturePoolId } from './types.ts';

export interface CultureNamePool {
    readonly firstNames: readonly string[];
    readonly surnames: readonly string[];
    readonly roles: readonly string[];
    readonly rolesEn?: readonly string[];
    readonly rolesFr?: readonly string[];
}

/**
 * 100+ notorious LLM RLHF/RLVR cliché first & last names strictly excluded from Casting Oracle generation.
 */
export const SLOP_BANNED_NAMES: ReadonlySet<string> = new Set([
    // Surnames
    'chen', 'vance', 'voss', 'thorne', 'blackwood', 'mercer', 'sterling', 'vale', 'kane',
    'vanderbilt', 'ashford', 'cross', 'frost', 'graves', 'harlow', 'holloway', 'kensington',
    'lockwood', 'montgomery', 'moreau', 'nightshade', 'pendleton', 'ravencroft', 'redwood',
    'reynolds', 'rooke', 'shadow', 'sinclair', 'steele', 'stone', 'storm', 'strider',
    'vaughn', 'vermillion', 'ward', 'westbrook', 'whitmore', 'wilder', 'winters', 'wraith',
    'lin', 'wong', 'zhang', 'patel', 'kovacs', 'volkov', 'rostova', 'dubois', 'laurent',
    // First names
    'elara', 'lyra', 'kael', 'silas', 'marcus', 'elena', 'aria', 'alaric', 'aurelia',
    'julian', 'victor', 'mara', 'seraphina', 'cassian', 'orion', 'nyx', 'nova', 'zephyr',
    'evelyn', 'lucas', 'liam', 'maya', 'chloe', 'elias', 'ezra', 'finn', 'gideon',
    'harper', 'iris', 'jasper', 'kai', 'kieran', 'lilith', 'logan', 'luna', 'malachi',
    'mateo', 'milo', 'nadia', 'nolan', 'oliver', 'rowan', 'ryder', 'sable', 'soren',
    'thorne', 'tristan', 'valen', 'vera', 'violet', 'wren', 'xavier', 'zara', 'zoe',
]);

export const NAME_POOLS: Record<CulturePoolId, CultureNamePool> = {
    en_modern: {
        firstNames: [
            'Hannah', 'Derek', 'Rachel', 'Owen', 'Priya', 'Caleb', 'Tessa', 'Gavin',
            'Naomi', 'Trevor', 'Claire', 'Devon', 'Lauren', 'Colin', 'Brenda', 'Keith',
            'Megan', 'Stuart', 'Denise', 'Darren', 'Simone', 'Craig', 'Valerie', 'Russell',
            'Fiona', 'Martin', 'Andrea', 'Neil', 'Bridget', 'Grant', 'Carla', 'Philip',
            'Amina', 'Hector', 'Toby', 'Keiko', 'Samira', 'Wes', 'Nora', 'Dante',
        ],
        surnames: [
            'Gallagher', 'Callahan', 'Kowalczyk', 'Bennett', 'Ramirez', 'Henderson', 'Morales',
            'Patterson', 'O’Connor', 'Takahashi', 'Alvarez', 'Brennan', 'Crawford', 'Delgado',
            'Ferguson', 'Foster', 'Guzman', 'Hoffman', 'Jensen', 'Kim', 'Lawson', 'McAllister',
            'McCarthy', 'Morrison', 'Okafor', 'Park', 'Perry', 'Porter', 'Quinn', 'Sanders',
            'Sullivan', 'Wallace', 'Walsh', 'Bates', 'Dolan', 'Bauer', 'Kowalski', 'Mendez',
        ],
        roles: [
            'pharmacist', 'delivery courier', 'bookkeeper', 'auto mechanic', 'librarian', 'florist',
            'night-shift cabbie', 'ER nurse', 'pawnshop clerk', 'history teacher', 'locksmith',
            'bartender', 'building super', 'local reporter', 'electrician', 'diner cook',
        ],
        rolesEn: [
            'pharmacist', 'delivery courier', 'bookkeeper', 'auto mechanic', 'librarian', 'florist',
            'night-shift cabbie', 'ER nurse', 'pawnshop clerk', 'history teacher', 'locksmith',
            'bartender', 'building super', 'local reporter', 'electrician', 'diner cook',
        ],
        rolesFr: [
            'pharmacien', 'livreuse', 'comptable', 'mécanicien auto', 'bibliothécaire', 'fleuriste',
            'chauffeur de nuit', 'infirmière des urgences', 'prêteur sur gages', 'professeur d’histoire', 'serrurier',
            'barman', 'concierge d’immeuble', 'journaliste local', 'électricien', 'cuisinier de diner',
        ],
    },
    fr_modern: {
        firstNames: [
            'Mireille', 'Benoît', 'Sabine', 'Cédric', 'Nathalie', 'Thibault', 'Delphine', 'Arnaud',
            'Sandrine', 'Florent', 'Corinne', 'Guillaume', 'Solène', 'Yannick', 'Pascale', 'Rémi',
            'Agnès', 'Jérôme', 'Laurence', 'Stéphane', 'Karine', 'Fabien', 'Béatrice', 'Loïc',
            'Nadine', 'Hervé', 'Fanny', 'Gilles', 'Amélie', 'Didier', 'Céline', 'Mickaël',
            'Salima', 'Rachid', 'Inès', 'Samir', 'Farida', 'Kamel', 'Leïla', 'Mehdi',
        ],
        surnames: [
            'Deschamps', 'Perrin', 'Marchand', 'Lemaître', 'Bouchard', 'Chevalier', 'Pelletier',
            'Vasseur', 'Caron', 'Delacroix', 'Picard', 'Gauthier', 'Fournier', 'Hamon', 'Benoist',
            'Chauvin', 'Tessier', 'Rivière', 'Lacroix', 'Charpentier', 'Morin', 'Poirier',
            'Courtois', 'Guérin', 'Allard', 'Boulanger', 'Lefèvre', 'Prévost', 'Maillard',
            'Benali', 'Haddad', 'Mansouri', 'Belaïd', 'Taleb', 'Khelifi', 'Da Silva', 'Ferreira',
        ],
        roles: [
            'pharmacien', 'livreuse', 'comptable', 'garagiste', 'archiviste', 'fleuriste',
            'chauffeur de nuit', 'infirmière', 'brocanteur', 'professeure de lycée', 'serrurier',
            'barman', 'gendarme', 'journaliste locale', 'électricien', 'restauratrice',
        ],
        rolesEn: [
            'pharmacist', 'delivery courier', 'accountant', 'auto mechanic', 'archivist', 'florist',
            'night driver', 'nurse', 'antique dealer', 'high school teacher', 'locksmith',
            'bartender', 'local officer', 'local reporter', 'electrician', 'bistro owner',
        ],
        rolesFr: [
            'pharmacien', 'livreuse', 'comptable', 'garagiste', 'archiviste', 'fleuriste',
            'chauffeur de nuit', 'infirmière', 'brocanteur', 'professeure de lycée', 'serrurier',
            'barman', 'gendarme', 'journaliste locale', 'électricien', 'restauratrice',
        ],
    },
    fr_historical: {
        firstNames: [
            'Gaspard', 'Berthe', 'Hippolyte', 'Philomène', 'Anselme', 'Madeleine', 'Évariste',
            'Sidonie', 'Théophile', 'Hortense', 'Léonard', 'Jeanne', 'Barnabé', 'Clémence',
            'Félix', 'Marguerite', 'Augustin', 'Célestine', 'Balthazar', 'Léontine', 'Honoré',
            'Eulalie', 'Prosper', 'Rosalie', 'Sébastien', 'Apolline', 'Urbain', 'Geneviève',
        ],
        surnames: [
            'Dufresne', 'Toussaint', 'Beauchamp', 'Vidal', 'Delmas', 'Chabert', 'Giraud',
            'Montagne', 'Besson', 'Lacombe', 'Roussel', 'Mallet', 'Gautier', 'Desrosiers',
            'Cousin', 'Favier', 'Vernet', 'Blanchard', 'Baudouin', 'Lévêque', 'Brière',
            'Grosjean', 'Peltier', 'Valette', 'Bouchon', 'Dumont', 'Perron', 'Chauvet',
        ],
        roles: [
            'horloger', 'colporteuse', 'clerc de notaire', 'blanchisseuse', 'apothicaire',
            'cocher', 'relieur', 'aubergiste', 'tailleur de pierre', 'couturière', 'herboriste',
            'sergent du guet', 'imprimeur', 'marchande aux halles', 'barbier-chirurgien',
        ],
        rolesEn: [
            'watchmaker', 'peddler', 'notary clerk', 'laundress', 'apothecary',
            'coachman', 'bookbinder', 'innkeeper', 'stonemason', 'seamstress', 'herbalist',
            'watch sergeant', 'printer', 'market vendor', 'barber-surgeon',
        ],
        rolesFr: [
            'horloger', 'colporteuse', 'clerc de notaire', 'blanchisseuse', 'apothicaire',
            'cocher', 'relieur', 'aubergiste', 'tailleur de pierre', 'couturière', 'herboriste',
            'sergent du guet', 'imprimeur', 'marchande aux halles', 'barbier-chirurgien',
        ],
    },
    european_noir: {
        firstNames: [
            'Tomaszek', 'Katarzyna', 'Marek', 'Zofia', 'Piotr', 'Agnieszka', 'Lukas', 'Petra',
            'Ondřej', 'Hana', 'Henrik', 'Maja', 'Kasper', 'Astrid', 'Dieter', 'Katrin',
            'Matteo', 'Chiara', 'Enzo', 'Federica', 'Javier', 'Carmen', 'Bram', 'Anouk',
            'Nils', 'Freja', 'Radek', 'Ivana', 'Goran', 'Milena',
        ],
        surnames: [
            'Krol', 'Nowak', 'Zieliński', 'Dvořák', 'Novotný', 'Lindholm', 'Nyström',
            'Bauer', 'Keller', 'Vogt', 'Ferri', 'Conti', 'Sartori', 'Navarro', 'Serrano',
            'Vermeer', 'De Vries', 'Bakker', 'Holm', 'Solvang', 'Pavlović', 'Horvat',
            'Szymański', 'Krawczyk', 'Richter', 'Scholz', 'Lombardi', 'Molina',
        ],
        roles: [
            'dockworker', 'night receptionist', 'customs clerk', 'pawnbroker', 'tram driver',
            'forensic photographer', 'bartender', 'private courier', 'union rep', 'locksmith',
            'antique dealer', 'taxi dispatcher', 'bailiff', 'newspaper typesetter',
        ],
        rolesEn: [
            'dockworker', 'night receptionist', 'customs clerk', 'pawnbroker', 'tram driver',
            'forensic photographer', 'bartender', 'private courier', 'union rep', 'locksmith',
            'antique dealer', 'taxi dispatcher', 'bailiff', 'newspaper typesetter',
        ],
        rolesFr: [
            'docker', 'réceptionniste de nuit', 'employé des douanes', 'prêteur sur gages', 'conducteur de tram',
            'photographe légiste', 'barman', 'coursier privé', 'délégué syndical', 'serrurier',
            'antiquaire', 'dispatcheur de taxis', 'huissier', 'typographe de presse',
        ],
    },
    fantasy_grounded: {
        firstNames: [
            'Bramwell', 'Tamsin', 'Oswin', 'Maren', 'Halvard', 'Brida', 'Corwin', 'Signe',
            'Edrick', 'Fenella', 'Garrick', 'Hilda', 'Ivor', 'Jorunn', 'Kenelm', 'Linnea',
            'Maddock', 'Nessa', 'Orin', 'Ragna', 'Stellan', 'Tova', 'Ulric', 'Willa',
            'Aldous', 'Berta', 'Cadoc', 'Dagne', 'Ewan', 'Gisela', 'Haldor', 'Ingrid',
        ],
        surnames: [
            'Alderbrook', 'Bramble', 'Caskmaker', 'Ditcher', 'Fletcher', 'Gorse', 'Hayward',
            'Ironmonger', 'Kilner', 'Loomis', 'Maltby', 'Nettleton', 'Oakhurst', 'Peatman',
            'Quarry', 'Ropemaker', 'Saddler', 'Thatcher', 'Upton', 'Wainwright', 'Yarrow',
            'Barley', 'Coombs', 'Fenwick', 'Grist', 'Hedger', 'Kettle', 'Marshman',
        ],
        roles: [
            'tanner', 'toll-keeper', 'chandler', 'ferryman', 'grain factor', 'cooper',
            'apothecary apprentice', 'muleteer', 'bell-founder', 'scullery head', 'stablehand',
            'caravan guard', 'ditch-warden', 'salt merchant', 'bookbinder',
        ],
        rolesEn: [
            'tanner', 'toll-keeper', 'chandler', 'ferryman', 'grain factor', 'cooper',
            'apothecary apprentice', 'muleteer', 'bell-founder', 'scullery head', 'stablehand',
            'caravan guard', 'ditch-warden', 'salt merchant', 'bookbinder',
        ],
        rolesFr: [
            'tanneur', 'péager', 'cirier', 'passeur', 'courtier en grains', 'tonnelier',
            'apprenti apothicaire', 'muletier', 'fondeur de cloches', 'chef d’office', 'palefrenier',
            'garde de caravane', 'garde-digue', 'marchand de sel', 'relieur',
        ],
    },
    scifi_grounded: {
        firstNames: [
            'Kenji', 'Amara', 'Dario', 'Sora', 'Tariq', 'Mei-Ling', 'Rohan', 'Tessa',
            'Idris', 'Yuki', 'Samira', 'Nikhil', 'Berenice', 'Oskar', 'Priya', 'Hector',
            'Zainab', 'Tomas', 'Aiko', 'Chidi', 'Farah', 'Eamon', 'Noor', 'Koji',
            'Svetlana', 'Rafael', 'Ananya', 'Mateusz', 'Laila', 'Daichi',
        ],
        surnames: [
            'Takahashi', 'Okafor', 'Mendoza', 'Kulkarni', 'Al-Mansoor', 'Lindqvist', 'Sato',
            'Mensah', 'Delgado', 'Chatterjee', 'Haddad', 'Kowalski', 'Nakamura', 'Diallo',
            'Salazar', 'Subramanian', 'Bianchi', 'Osei', 'Vargas', 'Ibrahim', 'Fujimoto',
            'Adebayo', 'Castillo', 'Desai', 'Nasser', 'Petrov', 'Watanabe', 'Boateng',
        ],
        roles: [
            'hydroponics tech', 'airlock rigger', 'cargo manifest auditor', 'coolant plumber',
            'salvage broker', 'med-bay orderly', 'orbital tug pilot', 'comms relay tech',
            'battery recycler', 'dockside cook', 'radiation safety inspector', 'drone mechanic',
        ],
        rolesEn: [
            'hydroponics tech', 'airlock rigger', 'cargo manifest auditor', 'coolant plumber',
            'salvage broker', 'med-bay orderly', 'orbital tug pilot', 'comms relay tech',
            'battery recycler', 'dockside cook', 'radiation safety inspector', 'drone mechanic',
        ],
        rolesFr: [
            'technicien hydroponique', 'arrimeur de sas', 'auditeur de cargaison', 'plombier caloporteur',
            'courtier en épaves', 'aide-soignant d’infirmerie', 'pilote de remorqueur orbital', 'technicien relais',
            'recycleur de batteries', 'cuisinier de quai', 'inspecteur radioprotection', 'mécanicien drones',
        ],
    },
};

export const AGE_HINTS: readonly string[] = [
    'début vingtaine',
    'fin vingtaine',
    'trentaine passée',
    'quarantaine',
    'cinquantaine',
    'soixantaine alerte',
];

export const AGE_HINTS_EN: readonly string[] = [
    'early twenties',
    'late twenties',
    'mid-thirties',
    'forties',
    'fifties',
    'sharp sixties',
];

export const QUIRK_SEEDS: readonly string[] = [
    'frotte machinalement son pouce taché d’encre',
    'évite le contact visuel quand il ou elle ment',
    'compte à voix basse en tapotant du doigt',
    'sent le café froid et le papier humide',
    'garde toujours un œil sur la sortie la plus proche',
    'ajuste ses manches avant de répondre',
    'porte une vieille montre bloquée à la même heure',
    'mâchonne un cure-dent ou un capuchon de stylo',
    'parle plus doucement quand la tension monte',
    'sourit rarement, mais d’un air franc quand ça arrive',
    'range instinctivement ce qui traîne sur la table',
    'boite légèrement par temps humide',
    'renifle brièvement avant de lâcher une mauvaise nouvelle',
    'porte des lunettes rayées au bout du nez',
    'se tient toujours de profil, jamais de face',
    'laisse traîner un demi-temps de silence avant chaque réponse',
];

export const QUIRK_SEEDS_EN: readonly string[] = [
    'absently rubs an ink-stained thumb',
    'avoids eye contact when shading the truth',
    'counts silently while tapping one finger',
    'smells faintly of cold coffee and damp paper',
    'keeps one eye on the nearest exit',
    'tugs at their cuffs before answering',
    'wears an old watch stuck on the same hour',
    'chews on a toothpick or pen cap',
    'drops their voice quieter as tension rises',
    'rarely smiles, but genuinely when they do',
    'instinctively straightens clutter on the table',
    'walks with a slight limp in damp weather',
    'sniffs once before delivering bad news',
    'wears scratched glasses perched low on the nose',
    'always stands slightly angled, never square-on',
    'leaves a half-beat pause before answering',
];

export const VOICE_TIC_SEEDS: readonly string[] = [
    'phrases sèches et coupées court',
    'humour pince-sans-rire',
    'digressions pratiques et terre-à-terre',
    'ton poli mais distant',
    'questions directes, déteste les détours',
    'vocabulaire de métier très concret',
    'optimisme nerveux qui cache mal la fatigue',
    'ton bourru qui s’adoucit dans les détails',
    'ironie discrète sans jamais hausser le ton',
    'parle vite puis s’interrompt net',
];

export const VOICE_TIC_SEEDS_EN: readonly string[] = [
    'clipped, dry sentences',
    'deadpan humor',
    'practical, down-to-earth tangents',
    'polite but distant tone',
    'blunt questions, hates beating around the bush',
    'concrete shop-floor vocabulary',
    'nervous optimism thinly masking exhaustion',
    'gruff manner that softens over small details',
    'quiet irony without ever raising their voice',
    'talks fast then cuts off abruptly',
];

export function getAgeHints(lang: ChatLang): readonly string[] {
    return lang === 'fr' ? AGE_HINTS : AGE_HINTS_EN;
}

export function getQuirkSeeds(lang: ChatLang): readonly string[] {
    return lang === 'fr' ? QUIRK_SEEDS : QUIRK_SEEDS_EN;
}

export function getVoiceTicSeeds(lang: ChatLang): readonly string[] {
    return lang === 'fr' ? VOICE_TIC_SEEDS : VOICE_TIC_SEEDS_EN;
}

export function getRolesForCulture(culture: CulturePoolId, lang: ChatLang): readonly string[] {
    const pool = NAME_POOLS[culture] ?? NAME_POOLS.fr_modern;
    if (lang === 'fr') return pool.rolesFr ?? pool.roles;
    return pool.rolesEn ?? pool.roles;
}
