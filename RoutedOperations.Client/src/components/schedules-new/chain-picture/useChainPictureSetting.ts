import { useCallback } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { getChainPictureEnabled, saveChainPictureEnabled } from '../../../services/chainPicturePreferenceApi';

export const CHAIN_PICTURE_QUERY_KEY = ['chain-picture-preference'] as const;

/**
 * The signed-in user's switch for the route picture above the schedule editor, kept on the server so it
 * follows them between machines. Off until they turn it on, and while it loads or fails to load.
 */
export function useChainPictureSetting() {
  const queryClient = useQueryClient();
  const { data } = useQuery({
    queryKey: CHAIN_PICTURE_QUERY_KEY,
    queryFn: getChainPictureEnabled,
    staleTime: 5 * 60_000,
    retry: false,
  });

  const mutation = useMutation({
    mutationFn: saveChainPictureEnabled,
    onMutate: async (next: boolean) => {
      await queryClient.cancelQueries({ queryKey: CHAIN_PICTURE_QUERY_KEY });
      const previous = queryClient.getQueryData<boolean>(CHAIN_PICTURE_QUERY_KEY);
      queryClient.setQueryData(CHAIN_PICTURE_QUERY_KEY, next);
      return { previous };
    },
    onError: (_error, _next, context) => queryClient.setQueryData(CHAIN_PICTURE_QUERY_KEY, context?.previous ?? false),
  });

  const setEnabled = useCallback((next: boolean) => mutation.mutate(next), [mutation]);
  return [data === true, setEnabled] as const;
}
