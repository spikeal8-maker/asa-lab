import { useLayoutEffect, useRef, useState } from 'react';
import { CATEGORY_OPTIONS, type ComponentCategory } from './component-catalog';
import type { ElectronicsWorkbenchController } from './use-electronics-workbench';
import { ChevronIcon, CloseIcon, GridIcon, ListIcon, SearchIcon } from './workbench-icons';

export function CatalogToolbar({
  controller: c,
  showAssemblies,
  setAssembliesOpen,
}: {
  controller: Pick<
    ElectronicsWorkbenchController,
    | 'category'
    | 'setCategory'
    | 'libraryQuery'
    | 'setLibraryQuery'
    | 'libraryView'
    | 'setLibraryView'
    | 'installAssembly'
  >;
  showAssemblies: boolean;
  setAssembliesOpen: (open: boolean) => void;
}): JSX.Element {
  const [searchOpen, setSearchOpen] = useState(false);
  const expanded = searchOpen || c.libraryQuery.length > 0;
  const searchInput = useRef<HTMLInputElement>(null);
  const searchButton = useRef<HTMLButtonElement>(null);
  const searchLabel = showAssemblies
    ? expanded
      ? 'Закрыть поиск сборок'
      : 'Поиск сборок'
    : expanded
      ? 'Закрыть поиск компонентов'
      : 'Поиск компонентов';
  const listView = c.libraryView === 'list';
  const viewLabel = listView ? 'Переключить на сетку' : 'Переключить на список';
  const closeSearch = () => {
    c.setLibraryQuery('');
    setSearchOpen(false);
    searchButton.current?.focus();
  };
  useLayoutEffect(() => {
    if (searchOpen) searchInput.current?.focus();
  }, [searchOpen]);
  return (
    <div className="workbench-library-heading">
      {expanded ? (
        <input
          ref={searchInput}
          className="workbench-library-search"
          aria-label={showAssemblies ? 'Поиск сборок' : 'Поиск компонентов'}
          placeholder={showAssemblies ? 'Поиск сборок' : 'Поиск по всем'}
          autoComplete="off"
          spellCheck={false}
          value={c.libraryQuery}
          onChange={(event) => c.setLibraryQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
              event.stopPropagation();
              closeSearch();
            }
          }}
        />
      ) : (
        <div className="workbench-library-category">
          <select
            value={showAssemblies ? 'assemblies' : c.category}
            onChange={(event) => {
              const open = event.target.value === 'assemblies';
              setAssembliesOpen(open);
              if (!open) c.setCategory(event.target.value as ComponentCategory);
            }}
            aria-label="Категория компонентов"
          >
            {c.installAssembly ? <option value="assemblies">Сборки</option> : null}
            {CATEGORY_OPTIONS.map((category) => (
              <option key={category.id} value={category.id}>
                {category.label}
              </option>
            ))}
          </select>
          <ChevronIcon />
        </div>
      )}
      <button
        ref={searchButton}
        type="button"
        className="workbench-library-search-toggle"
        onClick={expanded ? closeSearch : () => setSearchOpen(true)}
        aria-label={searchLabel}
        title={searchLabel}
        aria-expanded={expanded}
      >
        {expanded ? <CloseIcon /> : <SearchIcon />}
      </button>
      {!showAssemblies ? (
        <button
          type="button"
          className="workbench-library-view-toggle"
          aria-label={viewLabel}
          title={viewLabel}
          onClick={() => c.setLibraryView(listView ? 'grid' : 'list')}
        >
          {listView ? <GridIcon /> : <ListIcon />}
        </button>
      ) : null}
    </div>
  );
}
