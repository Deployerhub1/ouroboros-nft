// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice Test-only receiver that burns far more than PUSH_GAS in receive()
///         while `burn` is on, to prove mint push payments cannot be
///         gas-griefed and fall back to claimable. Never deploy this.
contract GasGriefReceiver {
    bool public burn = true;
    uint256 public sink;

    function setBurn(bool burn_) external {
        burn = burn_;
    }

    receive() external payable {
        if (burn) {
            uint256 x = sink;
            for (uint256 i = 0; i < 200_000; i++) {
                x = uint256(keccak256(abi.encodePacked(x, i)));
            }
            sink = x;
        }
    }

    function execute(address target, bytes calldata data) external payable returns (bytes memory) {
        (bool ok, bytes memory result) = target.call{value: msg.value}(data);
        if (!ok) {
            assembly {
                revert(add(result, 32), mload(result))
            }
        }
        return result;
    }
}
