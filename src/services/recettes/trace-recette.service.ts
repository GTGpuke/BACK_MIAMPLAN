// La trace, dans l'historique de la recette, de ses ingrédients et de ses étapes.
import { enregistrer } from '../historique/historique.service';

/* Les ingrédients et les étapes n'ont pas de fiche à eux : ils se lisent dans l'historique de leur
   recette. Ils se remplacent ensemble à chaque enregistrement (controllers/recipe), en écriture de
   masse, qu'aucun hook ne voit : c'est donc ICI que leur trace s'écrit, explicitement, une fois
   les lignes écrites. Elle compare la liste d'avant et celle d'après, sous une forme lisible (le
   NOM de l'aliment, jamais son identifiant), et ne dit rien quand rien n'a changé : renvoyer la
   recette telle quelle ne laisse aucune ligne. Dans une requête, elle rejoint la ligne des champs
   de la recette modifiés par le même geste (historique.service). */

export interface IngredientLisible {
  food: string;
  quantity: number;
  unit: string;
  size: string | null;
  note: string | null;
}

export interface EtapeLisible {
  text: string;
  timer_minutes: number | null;
}

export interface LignesLisibles {
  ingredients: IngredientLisible[];
  steps: EtapeLisible[];
}

export function tracerLignesDeRecette(
  idRecette: string,
  avant: LignesLisibles,
  apres: LignesLisibles
): void {
  const changements: Record<string, { avant: unknown; apres: unknown }> = {};
  for (const champ of ['ingredients', 'steps'] as const) {
    if (JSON.stringify(avant[champ]) !== JSON.stringify(apres[champ])) {
      changements[champ] = { avant: avant[champ], apres: apres[champ] };
    }
  }
  if (Object.keys(changements).length > 0) {
    void enregistrer('recipe', idRecette, 'updated', changements);
  }
}
